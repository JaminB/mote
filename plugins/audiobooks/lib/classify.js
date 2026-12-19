// Is a library item an audiobook? Pure: it sees what the host's classifier input holds (name, size
// and media files with their tags), never file contents.

// the host's audio kind (js/infer.js); the extension list is the same one, for input without kinds
const AUDIO = /\.(mp3|flac|wav|ogg|oga|opus|m4a|m4b|aac|wma|aiff|aif|alac|mka|weba)$/i
const isAudio = f => f.kind ? f.kind === 'audio' : AUDIO.test(f.path)
const HINT = /\b(audio ?books?|h(ö|oe)rbuch|librivox|unabridged|abridged|narrated by|read by)\b/i
const CHAPTER = /\b(chapter|chap|ch|part|section|kapitel|chapitre|book|disc)[\s._-]*\d+/i
const LIBRIVOX_FILE = /_\d{2,3}kb\.mp3$/i // LibriVox's own file names: title_01_author_64kb.mp3

const base = p => p.split('/').pop()
const folder = p => p.split('/').slice(0, -1).join('/')

/** -> { kind: 'audiobook', data } or null */
exports.classify = function (item) {
  const files = (item.files || []).filter(isAudio)
  if (!files.length) return null
  const name = item.name || ''
  let why = null
  if (files.some(f => /\.m4b$/i.test(f.path))) why = 'm4b'
  else if (HINT.test(name) || files.some(f => HINT.test(f.path) || HINT.test(f.album || ''))) why = 'named'
  else if (files.length >= 3 && files.filter(f => LIBRIVOX_FILE.test(f.path)).length >= files.length / 2) why = 'librivox'
  else if (files.length >= 3) {
    // a folder of numbered chapters, or long tracks: an album is rarely either
    const byFolder = new Map()
    for (const f of files) byFolder.set(folder(f.path), (byFolder.get(folder(f.path)) || 0) + 1)
    const chapters = files.filter(f => CHAPTER.test(base(f.path)) || CHAPTER.test(f.title || ''))
    const timed = files.filter(f => f.dur > 0)
    const avg = timed.length ? timed.reduce((n, f) => n + f.dur, 0) / timed.length : 0
    if (chapters.length >= Math.max(3, files.length / 2) && Math.max(...byFolder.values()) >= 3) why = 'chapters'
    else if (timed.length >= 3 && avg >= 20 * 60) why = 'long'
  }
  if (!why) return null
  return { kind: 'audiobook', data: { ...exports.describe(item, files), why } }
}

/** Author, title and series from tags first, then the item's name ("Author - Title (Series #2)"). */
exports.describe = function (item, files) {
  const tagged = files.find(f => f.artist || f.album) || {}
  const clean = s => String(s || '').replace(/[._]+/g, ' ').replace(/\s*[[(]?\b(unabridged|abridged|audiobook|mp3|m4b|\d{2,3}\s?kbps)\b[\])]?/gi, '').replace(/\s+/g, ' ').trim()
  const name = clean(item.name)
  let author = clean(tagged.artist)
  let title = clean(tagged.album)
  const dash = /^(.+?)\s+-\s+(.+)$/.exec(name)
  if (!author && dash) author = dash[1]
  if (!title) title = dash ? dash[2] : name
  let series = null; let number = null
  const s = /[([]\s*([^()[\]]+?)\s*(?:book|#|vol\.?|volume)\s*(\d+)\s*[)\]]/i.exec(item.name || '') || /\b(.+?)\s+(?:book|#)\s*(\d+)\b/i.exec(title)
  if (s) { series = clean(s[1]).replace(/[,\s-]+$/, ''); number = +s[2] }
  title = title.replace(/\s*[([][^)\]]*(?:book|#|vol)[^)\]]*[)\]]\s*/i, ' ').trim() || title
  return { author: author.slice(0, 80) || null, title: title.slice(0, 120) || 'untitled', series: series ? series.slice(0, 80) : null, number }
}
