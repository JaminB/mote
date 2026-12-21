// Subtitles for the video in the theater. Two sources, both a stranger's: files inside a torrent and
// text a plugin supplies. Neither reaches a <track> as written: parseSubtitles() reads SRT or WebVTT
// into plain cues, keeping only times and text with <i>, <b> and <u>, and toVtt() writes a new file
// from them. createTracks() keeps the plugins' tracks on one video. Pure; app.js makes the elements.

/** What a plugin may supply (plugin-api.js). */
export const SUB_LIMITS = { text: 400000, cues: 10000, cueText: 1000, label: 60, offset: 600, seconds: 24 * 60 * 60, tracks: 4 }
/** A file inside the torrent: read by the page itself, which already leaves out files of 2 MB or more. */
export const FILE_SUB_LIMITS = { ...SUB_LIMITS, text: 2e6, cues: 50000 }

const TIME = String.raw`(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})`
const TIMING = new RegExp(String.raw`^\s*${TIME}\s*-->\s*${TIME}(?:\s|$)`)
const secondsOf = (h, m, s, f) => +(h || 0) * 3600 + +m * 60 + +s + +f.padEnd(3, '0') / 1000

const ENTITY = { amp: '&', lt: '<', gt: '>', nbsp: '\u00a0', lrm: '\u200e', rlm: '\u200f', quot: '"', apos: "'" }
const escaped = s => s
  .replace(/&(amp|lt|gt|nbsp|lrm|rlm|quot|apos);/g, (_, n) => ENTITY[n])
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// A tag, or an inline timestamp. A "<" that starts neither ("1 < 2", "<3") is text.
const TAG = /<(\/?)([a-z][a-z0-9]*)?(?:[^<>]*)>/gi
const isTag = (m, name) => !!name || /^<(?:\/|[\d:.]+)>$/.test(m)

/** One cue's text: <i>, <b> and <u> written again and closed, every other tag gone, the rest escaped. */
function cueText (raw) {
  // SRT files carry SubStation overrides such as {\an8}: positions, never words
  const s = raw.replace(/\{\\[^{}]*\}/g, '')
  const open = []
  let out = ''
  let at = 0
  for (const m of s.matchAll(TAG)) {
    if (!isTag(m[0], m[2])) continue
    out += escaped(s.slice(at, m.index))
    at = m.index + m[0].length
    const tag = (m[2] || '').toLowerCase()
    if (!['i', 'b', 'u'].includes(tag)) continue
    if (!m[1]) { if (!open.includes(tag)) { open.push(tag); out += `<${tag}>` } } else if (open.includes(tag)) {
      let t
      do { t = open.pop(); out += `</${t}>` } while (t !== tag)
    }
  }
  out += escaped(s.slice(at))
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
  const lines = text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').split('\n')
  const vtt = /^WEBVTT(?:\s|$)/.test(lines[0])
  const cues = []
  let dropped = 0
  let i = 0
  if (vtt) while (i < lines.length && lines[i].trim() && !TIMING.test(lines[i])) i++
  while (i < lines.length) {
    if (vtt && /^(?:STYLE|REGION|NOTE)(?:\s|$)/.test(lines[i])) {
      while (i < lines.length && lines[i].trim()) i++
      continue
    }
    const t = TIMING.exec(lines[i++])
    if (!t) continue // a cue's number or name, or text that belongs to no cue
    const body = []
    while (i < lines.length && lines[i].trim() && !TIMING.test(lines[i])) body.push(lines[i++])
    // no blank line before the next cue: its number was read as this one's last line
    if (i < lines.length && lines[i].trim() && /^\s*\d+\s*$/.test(body.at(-1) ?? '')) body.pop()
    const start = secondsOf(t[1], t[2], t[3], t[4])
    const end = secondsOf(t[5], t[6], t[7], t[8])
    const raw = body.join('\n')
    const words = start < end && end <= limits.seconds && raw.length <= limits.cueText ? cueText(raw) : ''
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
 * replaces stays until then, so a change of offset does not blank the subtitles.
 */
export function createTracks ({ make, drop, max = SUB_LIMITS.tracks }) {
  const tracks = new Map() // plugin id -> { track, handles: [oldest ... newest] }
  const show = (pid, track) => {
    const rec = tracks.get(pid) || { handles: [] }
    rec.track = track
    tracks.set(pid, rec)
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
    clear,
    /** Take off the tracks of every plugin not in `keep` (a Set of ids). */
    prune (keep) { for (const pid of [...tracks.keys()]) if (!keep.has(pid)) clear(pid) },
    dispose () { for (const pid of [...tracks.keys()]) clear(pid) },
    get size () { return tracks.size }
  }
}
