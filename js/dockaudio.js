// Audio the browser cannot decode, in the dock: which files are converted without trying them first, where
// the converter reads them from, and the silent stand-in that keeps the dock's clock.
//
// The converter (fixaudio.js PcmPlayer) plays sound in step with a media element's clock: a film's own
// <video> in the theater. An <audio> element cannot even load a WMA file, so it plays a silent WAV of the
// same length instead. Its clock, seeking, speed, 'ended' and media keys are then the element's own, and
// everything the dock does with an audio element (books, places, next track) works unchanged.
import { extOf } from './infer.js'

// What canPlayType is asked; a browser that says it can (Safari and AIFF, say) plays the file itself.
const MIME = {
  wma: 'audio/x-ms-wma',
  asf: 'video/x-ms-asf',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  aifc: 'audio/aiff',
  caf: 'audio/x-caf',
  ac3: 'audio/ac3',
  eac3: 'audio/eac3'
}
// No browser decodes these, and none has a type to ask about.
const NEVER = new Set('ape wv tta mpc tak dts thd mlp ra rm amr shn dsf dff'.split(' '))

/** Convert without trying the element first? canPlay: the element's canPlayType. */
export function convertFirst (path, canPlay = () => '') {
  const ext = extOf(String(path || ''))
  if (MIME[ext]) return !canPlay(MIME[ext])
  return NEVER.has(ext)
}

/**
 * Where the converter reads the file: 'asf' and 'mkv' in pieces around the playhead (asf.js, mkv.js),
 * anything else as a whole copy in temporary storage first.
 */
export function sourceKind (path) {
  const ext = extOf(String(path || ''))
  if (ext === 'wma' || ext === 'asf') return 'asf'
  if (ext === 'mka' || ext === 'mkv' || ext === 'webm' || ext === 'weba') return 'mkv'
  return 'copy'
}

// 8-bit mono at a low rate Chrome accepts: 3 KB a second (an hour is 10.8 MB, built from one block repeated)
export const STAND_IN = { rate: 3000, block: 1 << 16, silence: 0x80 } // unsigned 8-bit: 0x80 is the zero line

/**
 * A silent WAV of `seconds`: its 44-byte header, then `blocks` whole blocks of STAND_IN.silence and `rest`
 * bytes more. null without a usable length.
 */
export function standIn (seconds) {
  if (!(seconds > 0) || !Number.isFinite(seconds)) return null
  const { rate, block } = STAND_IN
  const size = Math.ceil(seconds * rate)
  const header = new Uint8Array(44)
  const dv = new DataView(header.buffer)
  const text = (o, s) => { for (let i = 0; i < 4; i++) header[o + i] = s.charCodeAt(i) }
  text(0, 'RIFF'); dv.setUint32(4, 36 + size, true); text(8, 'WAVE')
  text(12, 'fmt '); dv.setUint32(16, 16, true)
  dv.setUint16(20, 1, true) // PCM
  dv.setUint16(22, 1, true) // mono
  dv.setUint32(24, rate, true); dv.setUint32(28, rate, true) // samples and bytes a second
  dv.setUint16(32, 1, true); dv.setUint16(34, 8, true) // 1 byte a sample, 8 bits
  text(36, 'data'); dv.setUint32(40, size, true)
  return { header, size, blocks: Math.floor(size / block), rest: size % block }
}

/** The length ffmpeg reports for its input ("Duration: 01:02:03.45"), in seconds, or null. */
export function logDuration (lines) {
  for (const line of lines || []) {
    const m = /Duration:\s*(\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(line)
    if (m) return +m[1] * 3600 + +m[2] * 60 + +m[3] || null
  }
  return null
}

/**
 * The dock's play button while the converter may hold the element paused: it shows pause when sound is
 * on its way (the listener asked for it) even though the element itself is paused.
 */
export function dockPlaying ({ paused = true, holding = false, want = false } = {}) {
  return !paused || (holding && want)
}
