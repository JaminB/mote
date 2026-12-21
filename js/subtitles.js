// Subtitles for the video in the theater. Two sources, both a stranger's: files inside a torrent and
// text a plugin supplies. Neither reaches a <track> as written: parseSubtitles() reads SRT or WebVTT
// into plain cues, keeping only times and text with <i>, <b> and <u>, and toVtt() writes a new file
// from them. createTracks() keeps the plugins' tracks on one video. Pure; app.js makes the elements.

/** What a plugin may supply (plugin-api.js). */
export const SUB_LIMITS = { text: 400000, cues: 10000, cueText: 1000, label: 60, offset: 600, seconds: 24 * 60 * 60, tracks: 4 }
/** A file inside the torrent: read by the page itself, which already leaves out files of 2 MB or more. */
export const FILE_SUB_LIMITS = { ...SUB_LIMITS, text: 2e6, cues: 50000, cueText: 10000 }

const TIME = String.raw`(?:(\d{1,3}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?`
const TIMING = new RegExp(String.raw`^\s*${TIME}\s*-->\s*${TIME}(?:\s|$)`)
const secondsOf = (h, m, s, f) => +(h || 0) * 3600 + +m * 60 + +s + +(f || '0').padEnd(3, '0') / 1000

// Character references a browser would have read: every Latin-1 name in order from U+00A0, and the
// other ones subtitles use. Anything else that looks like one is text.
const LATIN1 = ('nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 ' +
  'sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc ' +
  'Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve ' +
  'Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute ' +
  'acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ' +
  'ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml').split(' ')
const ENTITY = new Map([
  ...LATIN1.map((n, i) => [n, String.fromCharCode(0xa0 + i)]),
  ...Object.entries({
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", hellip: '\u2026', ndash: '\u2013', mdash: '\u2014', lsquo: '\u2018', rsquo: '\u2019', sbquo: '\u201a',
    ldquo: '\u201c', rdquo: '\u201d', bdquo: '\u201e', lsaquo: '\u2039', rsaquo: '\u203a', bull: '\u2022', trade: '\u2122', euro: '\u20ac', OElig: '\u0152', oelig: '\u0153',
    Scaron: '\u0160', scaron: '\u0161', Yuml: '\u0178', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009', zwnj: '\u200c', zwj: '\u200d', lrm: '\u200e', rlm: '\u200f'
  })
])
function codePoint (n) {
  if (n === 9 || n === 10 || n === 13) return ' ' // a line end here could end the cue
  if (n >= 0x80 && n < 0xa0) { // written for Windows-1252, and read so by browsers
    const c = new TextDecoder('windows-1252').decode(Uint8Array.of(n))
    return c.charCodeAt(0) < 0xa0 ? '' : c
  }
  return n < 32 || n === 127 || (n >= 0xd800 && n < 0xe000) || n > 0x10ffff ? '' : String.fromCodePoint(n)
}
const decoded = s => s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z][a-z0-9]{1,7}));/gi, (m, dec, hex, name) =>
  dec ? codePoint(parseInt(dec, 10)) : hex ? codePoint(parseInt(hex, 16)) : ENTITY.get(name) ?? m)
const escaped = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// What stands between "<" and ">": a tag's name, or an inline timestamp. "<3 you>" is neither: text.
// Matched in two steps: one pattern for both went over a "<" with no ">" again for every letter.
const ANGLES = /<([^<>]*)>/g
const TAG = /^(\/?)([a-z][a-z0-9]*)/i

/**
 * One cue's text: <i>, <b> and <u> written again and closed, every other tag gone, the rest escaped;
 * '' when the words (without the tags) are longer than max.
 */
function cueText (raw, max) {
  // SRT files carry SubStation overrides such as {\an8}: positions, never words
  const s = raw.replace(/\{\\[^{}]*\}/g, '')
  const open = []
  let out = ''
  let at = 0
  let length = 0
  const words = to => { const w = decoded(s.slice(at, to)); length += w.length; out += escaped(w) }
  for (const m of s.matchAll(ANGLES)) {
    const name = TAG.exec(m[1])
    if (!name && !/^(?:\/|[\d:.]+)$/.test(m[1])) continue
    words(m.index)
    at = m.index + m[0].length
    const tag = name ? name[2].toLowerCase() : ''
    if (!['i', 'b', 'u'].includes(tag)) continue
    if (!name[1]) { if (!open.includes(tag)) { open.push(tag); out += `<${tag}>` } } else if (open.includes(tag)) {
      let t
      do { t = open.pop(); out += `</${t}>` } while (t !== tag)
    }
  }
  words(s.length)
  if (length > max || !out.replace(/<[^>]*>/g, '').trim()) return '' // formatting alone is no words
  while (open.length) out += `</${open.pop()}>`
  // a blank line would end the cue in the file toVtt() writes
  return out.split('\n').map(l => l.trim()).filter(Boolean).join('\n')
}

/**
 * SRT or WebVTT text -> { cues: [{ start, end, text }], dropped }. Header metadata, STYLE, REGION and NOTE
 * blocks, cue names and cue settings are left out; dropped counts cues with impossible times, no text or
 * too much of it. Throws a RangeError when the text or the number of cues is over the limits.
 */
export function parseSubtitles (text, limits = SUB_LIMITS) {
  if (text.length > limits.text) throw new RangeError(`the subtitles are longer than ${limits.text} characters`)
  // control characters say nothing in a subtitle (U+0000 is an error in WebVTT)
  // eslint-disable-next-line no-control-regex
  const lines = text.replace(/^\ufeff/, '').replace(/\r+\n?/g, m => m.endsWith('\n') ? '\n' : '\n'.repeat(m.length)).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').split('\n')
  const vtt = /^WEBVTT(?:\s|$)/.test(lines[0])
  const cues = []
  let dropped = 0
  let i = 0
  if (vtt) while (i < lines.length && lines[i] !== '' && !TIMING.test(lines[i])) i++
  while (i < lines.length) {
    if (vtt && /^(?:STYLE|REGION|NOTE)(?:\s|$)/.test(lines[i])) {
      while (i < lines.length && lines[i] !== '') i++
      continue
    }
    const t = TIMING.exec(lines[i++])
    if (!t) continue // a cue's number or name, or text that belongs to no cue
    const body = []
    // only an empty line ends a cue; one holding spaces does not (cueText leaves it out)
    while (i < lines.length && lines[i] !== '' && !TIMING.test(lines[i])) body.push(lines[i++])
    // no empty line before the next cue: its number was read as this one's last line
    if (i < lines.length && lines[i] !== '' && /^\s*\d+\s*$/.test(body.at(-1) ?? '')) body.pop()
    const start = secondsOf(t[1], t[2], t[3], t[4])
    const end = secondsOf(t[5], t[6], t[7], t[8])
    const real = [t[2], t[3], t[6], t[7]].every(n => n < 60)
    const words = real && start < end && end <= limits.seconds ? cueText(body.join('\n'), limits.cueText) : ''
    if (!words) { dropped++; continue }
    if (cues.length >= limits.cues) throw new RangeError(`the subtitles have more than ${limits.cues} cues`)
    cues.push({ start, end, text: words })
  }
  return { cues, dropped }
}

const pad = (n, w = 2) => String(n).padStart(w, '0')
const stamp = ms => `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`

/** parseSubtitles()' cues as a WebVTT file, `offset` seconds later (earlier when negative). */
export function toVtt (cues, offset = 0) {
  const out = ['WEBVTT']
  for (const c of cues) {
    const start = Math.max(0, Math.round((c.start + offset) * 1000))
    const end = Math.round((c.end + offset) * 1000)
    if (end > start) out.push(`${stamp(start)} --> ${stamp(end)}\n${c.text}`)
  }
  return out.join('\n\n') + '\n'
}

/** A language tag for srclang; 'und' (not known) for anything that does not look like one. */
export const langTag = s => typeof s === 'string' && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(s) ? s : 'und'

/**
 * The plugins' tracks on one video, one per plugin. make(vtt, { pid, label, lang }, ready) puts a track
 * on the video and calls ready() once its cues are loaded; drop(handle) takes it off. The track a new one
 * replaces stays until then, so a change of offset does not blank the subtitles. Until attach() says the
 * video element is there, tracks are only remembered.
 */
export function createTracks ({ make, drop, max = SUB_LIMITS.tracks }) {
  let attached = false
  const tracks = new Map() // plugin id -> { track, handles: [oldest ... newest] }
  const show = (pid, track) => {
    const rec = tracks.get(pid) || { handles: [] }
    rec.track = track
    tracks.set(pid, rec)
    if (!attached) return
    const handle = make(toVtt(track.cues, track.offset), { pid, label: track.label, lang: track.lang }, () => {
      const n = rec.handles.indexOf(handle)
      if (n > 0) rec.handles.splice(0, n).forEach(drop)
    })
    rec.handles.push(handle)
  }
  const clear = pid => {
    const rec = tracks.get(pid)
    tracks.delete(pid)
    rec?.handles.splice(0).forEach(drop)
  }
  return {
    /** track: { cues, label, lang, offset } -> false when other plugins already hold every place. */
    set (pid, track) {
      if (!tracks.has(pid) && tracks.size >= max) return false
      show(pid, track)
      return true
    },
    /** -> false when the plugin has no track here. */
    offset (pid, offset) {
      const rec = tracks.get(pid)
      if (!rec) return false
      show(pid, { ...rec.track, offset })
      return true
    },
    /** What the plugin itself has on the video: { label, offset }, or null. */
    get (pid) {
      const t = tracks.get(pid)?.track
      return t ? { label: t.label, offset: t.offset } : null
    },
    attach () {
      if (attached) return
      attached = true
      for (const [pid, rec] of tracks) show(pid, rec.track)
    },
    clear,
    /** Take off the tracks of every plugin not in `keep` (a Set of ids). */
    prune (keep) { for (const pid of [...tracks.keys()]) if (!keep.has(pid)) clear(pid) },
    dispose () { for (const pid of [...tracks.keys()]) clear(pid) },
    get size () { return tracks.size }
  }
}

/**
 * Which of a video's text tracks shows. list(): its tracks, as { mode }. adding() is called before a
 * track is put on the video: Chrome then also turns on one in the browser's language. show() puts a plugin's track in
 * place of the one showing; hide(), called before a track is taken off, gives the place back, unless
 * the user has turned the subtitles off or picked others since.
 */
export function createModes (list) {
  const before = new WeakMap() // a track shown here -> the one it took the place of, or null: none was on
  const note = t => before.set(t, list().find(x => x !== t && x.mode === 'showing') || null)
  return {
    adding: note,
    show (t) {
      // what adding() saw, unless the user has picked another since
      const b = before.get(t)
      if (b === undefined || (b && b.mode !== 'showing')) note(t)
      for (const x of list()) {
        if (x === t) continue
        x.mode = 'disabled'
      }
      t.mode = 'showing'
    },
    hide (t) {
      if (t.mode !== 'showing') return
      const there = new Set(list())
      let b = before.get(t)
      while (b && !there.has(b)) b = before.get(b) // replaced or cleared meanwhile: the one before that
      t.mode = 'disabled'
      if (b) b.mode = 'showing'
    }
  }
}
