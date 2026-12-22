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
// maxSeconds: longer than any real file (100 h is 1.08 GB of stand-in); a header claiming more is broken or hostile
export const STAND_IN = { rate: 3000, block: 1 << 16, silence: 0x80, maxSeconds: 100 * 3600 } // 0x80: 8-bit zero line

/**
 * A silent WAV of `seconds`: its 44-byte header, then `blocks` whole blocks of STAND_IN.silence and `rest`
 * bytes more. null without a usable length.
 */
export function standIn (seconds) {
  if (!(seconds > 0) || !(seconds <= STAND_IN.maxSeconds)) return null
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

/** The length ffmpeg reports for its input ("Duration: 01:02:03.45"), in seconds, or null (also past STAND_IN.maxSeconds). */
export function logDuration (lines) {
  for (const line of lines || []) {
    const m = /Duration:\s*(\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(line)
    if (m) return usableLength(+m[1] * 3600 + +m[2] * 60 + +m[3])
  }
  return null
}

/** A length the dock can stand in for and may keep (lib.learn), else null. */
export const usableLength = s => (typeof s === 'number' && s > 0 && s <= STAND_IN.maxSeconds) ? s : null

/**
 * The dock's play button while the converter may hold the element paused: it shows pause when sound is
 * on its way (the listener asked for it) even though the element itself is paused.
 */
export function dockPlaying ({ paused = true, holding = false, want = false } = {}) {
  return !paused || (holding && want)
}

// MediaError codes that say the browser cannot decode the file (anything else is the network or the bridge)
const MEDIA_ERR_DECODE = 3
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4

/**
 * An element error before the file ever played: convert it? Only when the browser says it cannot decode it.
 * A network error (a bridge that answers 5xx or was restarted) on an MP3 must never start a whole-file copy.
 */
export function convertOnError ({ code, played = false, converted = false } = {}) {
  if (played || converted) return false
  return code === MEDIA_ERR_DECODE || code === MEDIA_ERR_SRC_NOT_SUPPORTED
}

/**
 * Start the dock's converter as soon as its stand-in is loaded? Not while the theater converts a film's sound,
 * unless the listener asked for this file to play: preparing it must not stop the film's.
 */
export const startNow = ({ want = false, theater = false } = {}) => want || !theater

/** A slice of the file the dock can use: it must also say how long the file is (the stand-in needs it). */
export const sliceUsable = slicer => !!slicer && usableLength(slicer.duration) != null

// Temporary copies in OPFS ("fx-…"). Each tab names its own and holds a Web Lock on every copy in use, so a
// start-up in another tab removes only copies nobody holds (a crashed tab's).
export const TEMP_PREFIX = 'fx-'
/** The copy's name: this tab's id, the torrent and the file, and whether it is the dock's. */
export const tempName = ({ tab, hash, idx, dock = false }) => `${TEMP_PREFIX}${dock ? 'a-' : ''}${tab}-${String(hash).slice(0, 8)}-${idx}`
/** The Web Lock held while the copy is in use. */
export const tempLock = name => `mote:${name}`
/** One of those copies (start-up removes the ones no lock holds). */
export const isTemp = name => typeof name === 'string' && name.startsWith(TEMP_PREFIX)
