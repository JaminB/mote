// What a search found, as works: a film, a show, an album, a book or a file, each once, with every copy of it inside.
// Pure: app.js hands in the library's own items and the rows of the plugins; nothing here is stored or asked.
//
//   libraryWork(hit, ctx, ask)  a catalog item (js/catalog.js), this library's or a linked one's -> { ...work, copies }
//   rowWork(row, source)        a plugin's row (js/plugin-page.js searchResults) -> the same, with one copy
//   gather(list)                works with the same work joined, in the order they came
//   ranked(works, ask, me)      the best first, their copies in the same order; what a plugin answered stays, however little it fits
//
// A row is a stranger's: searchResults and source-fields.js have checked its values, and here every name is cut again
// before it is read, a row can join one work only, and the joining looks at a bounded number of works.
//
// A copy: { id, hash, work fields it says itself (title, by, year, season, episode), quality, res, form, lang, size, dur,
//   note (what its site says of it), link (its page there), here, mote, health, seeds, plays, reads, private, inLib, from: [source], lib | row: what app.js plays and adds }
// A source: { kind: 'here' | 'mote' | 'plugin', id, name, via } via: the Mote a plugin was borrowed from (none yet).
import { identify, packOf } from './naming.js'
import { LOSSLESS } from './catalog.js'
import { tokens, normRes, normSource, normCodec } from './query.js'
import { parseQuery, nameFit, nameWords, rank, order, W } from './rank.js'
import { canRead, foundWords } from './booklines.js'

export const WORK_LIMITS = { copies: 200, twins: 50, name: 200, seeds: 1e7 }
export const GROUPS = [['film', 'films'], ['show', 'shows'], ['music', 'music'], ['book', 'books'], ['other', 'other']]
const GROUP_OF = { movie: 'film', show: 'show', season: 'show', episode: 'show', album: 'music', track: 'music', audiobook: 'book', ebook: 'book', book: 'book', other: 'other' }
export const KIND_WORDS = { film: 'film', show: 'show', music: 'album', book: 'book', other: 'file' }

const own = (o, k) => typeof k === 'string' && Object.hasOwn(o, k) ? o[k] : undefined
const uniq = list => [...new Set(list)]
const sum = list => list.reduce((n, x) => n + x, 0)
const two = n => String(n).padStart(2, '0')
const cut = s => typeof s === 'string' ? s.slice(0, WORK_LIMITS.name) : ''

/** What a resolution is called on a chip: 4k, 1080p …; null when it is none. */
export function resWord (r) {
  const v = normRes(String(r ?? '').slice(0, 12))
  return v === '2160p' ? '4k' : /^\d{3,4}p$/.test(v || '') ? v : null
}
/** "season 2, episode 5", "season 2", "seasons 1 to 3"; '' for no season. */
export function partWords ({ seasons = [], season = null, episode = null }) {
  const list = uniq(season != null ? [season] : seasons).sort((a, b) => a - b)
  if (!list.length) return ''
  if (episode != null) return `season ${list[0]}, episode ${episode}`
  if (list.length === 1) return list[0] === 0 ? 'specials' : `season ${list[0]}`
  return list.at(-1) - list[0] === list.length - 1 ? `seasons ${list[0]} to ${list.at(-1)}` : `seasons ${list.slice(0, 6).join(', ')}`
}
const join = list => list.filter(Boolean).join(' · ')

/* ------------------------------------------------------------------ the library's items */

// how a copy stands here: its files, all or some of them on this disk, or whole on a linked Mote
function standing (refs, ctx) {
  const hs = uniq(refs.map(r => r.h))
  const on = refs.filter(r => ctx.disk(r.h, r.i)).length
  const inLib = hs.some(h => ctx.has(h))
  const motes = [...new Map(hs.flatMap(h => ctx.motes(h)).map(m => [m.id, m])).values()]
  const lends = motes.filter(m => m.lends)
  const mote = lends.find(m => m.on) || (inLib ? null : motes.find(m => !m.on)) || null
  return {
    here: on && on === refs.length ? 'whole' : on ? 'part' : null,
    mote: mote && { name: mote.name, on: mote.on },
    inLib,
    private: hs.some(h => ctx.isPrivate(h)),
    from: [...(inLib ? [ctx.self] : []), ...motes.map(m => ({ kind: 'mote', id: m.id, name: m.name, via: null }))]
  }
}
function libCopy (lib, refs, size, dur, ctx, more) {
  const at = standing(refs, ctx)
  const h = refs[0].h
  const local = at.here || at.mote?.on
  return { id: h + ':' + refs[0].i, hash: h, refs, plays: ctx.plays?.(h, refs[0].i) ?? null, size: size || null, dur: dur || null, ...at, health: local || at.private ? null : ctx.health(h, size, dur), seeds: null, lang: null, form: null, res: null, lib, row: null, ...more }
}
const videoWords = v => join([resWord(v.resolution), v.source, v.hdr])

/** ask: { season, episode } as typed: a show's copy that holds that episode points to it. */
export function libraryWork (hit, ctx, ask = {}) {
  const { kind, item } = hit
  const base = { id: kind + ':' + item.id, title: cut(item.title), by: null, also: [], year: item.year || null, ids: item.ids || {}, item: { kind, item }, pic: null, len: '', why: (hit.why || []).filter(x => ![item.title, item.artist, item.author].includes(x.text)), rows: hit.rows || [], floor: !!hit.floor, n: hit.n ?? null }
  if (kind === 'movie') {
    return { ...base, kind: 'film', dur: item.dur || null, copies: (item.versions || []).map(v => libCopy({ kind, item, v }, v.parts, v.size, v.dur, ctx, { quality: videoWords(v) || v.label || '', res: resWord(v.resolution) })) }
  }
  if (kind === 'show') {
    // one copy for each torrent: what it holds of the show
    const by = new Map()
    for (const ep of item.episodes || []) {
      for (const v of ep.versions || []) {
        const h = v.parts?.[0]?.h
        if (!h) continue
        if (!by.has(h)) by.set(h, [])
        by.get(h).push({ ep, v })
      }
    }
    const copies = [...by.values()].map(list => {
      const exact = ask.episode != null && list.find(x => x.ep.season === ask.season && x.ep.episode <= ask.episode && (x.ep.episodeEnd ?? x.ep.episode) >= ask.episode)
      const seasons = uniq(list.map(x => x.ep.season).filter(n => n != null))
      const part = exact ? { season: ask.season, episode: ask.episode } : list.length === 1 ? { season: list[0].ep.season ?? null, episode: list[0].ep.episode ?? null } : seasons.length === 1 ? { season: seasons[0], episode: null } : seasons.includes(ask.season) ? { season: ask.season, episode: null } : { season: seasons[0] ?? null, episode: null }
      const used = exact ? [exact] : list
      const res = uniq(list.map(x => resWord(x.v.resolution)).filter(Boolean))
      const words = item.dated || (part.episode == null && item.absolute) ? '' : partWords({ seasons: exact || list.length === 1 ? [] : seasons, ...(exact || list.length === 1 ? part : {}) })
      return libCopy({ kind, item, ep: exact ? exact.ep : list.length === 1 ? list[0].ep : null, v: exact ? exact.v : list.length === 1 ? list[0].v : null, hash: list[0].v.parts[0].h }, used.flatMap(x => x.v.parts), sum(used.map(x => x.v.size || 0)), sum(used.map(x => x.v.dur || 0)), ctx,
        { quality: join([words, res.join(', '), res.length ? '' : list[0].v.source]), res: res[0] || null, ...part })
    })
    const n = item.seasons?.length || 0
    return { ...base, kind: 'show', len: n > 1 ? `${n} seasons` : `${item.episodes?.length || 0} ${item.episodes?.length === 1 ? 'episode' : 'episodes'}`, copies }
  }
  if (kind === 'album') {
    return { ...base, kind: 'music', by: cut(item.artist) || null, dur: item.dur || null, len: item.tracks?.length ? `${item.tracks.length} ${item.tracks.length === 1 ? 'song' : 'songs'}` : '', copies: (item.versions || []).map(v => libCopy({ kind, item, v }, v.tracks.map(t => t.ref), v.size, v.dur, ctx, { quality: v.ext || '', form: formOf(v.ext) })) }
  }
  if (kind === 'book') {
    const heard = (item.versions || []).filter(v => v.chapters?.length).map(v => libCopy({ kind, item, v }, v.chapters.map(c => c.ref), v.size, v.dur, ctx, { quality: join([v.ext, v.narrator && 'read by ' + cut(v.narrator)]), form: formOf(v.ext) }))
    // its files to read: one the reader knows opens there, any other on the book's page
    const read = (item.texts || []).map(t => libCopy({ kind, item, v: null, text: t }, [t.ref], t.size, null, ctx, { quality: join([cut(t.ext).toUpperCase(), 'to read']), lang: cut(t.lang) || null, reads: canRead(t), opens: !canRead(t) }))
    return { ...base, kind: 'book', by: cut(item.author) || null, dur: item.versions?.[0]?.dur || null, len: read.length ? foundWords(item, ctx.facts?.(item.texts[0])) : '', copies: [...heard, ...read] }
  }
  // a file, or a torrent by its name: { h, i, name, size, media }
  return { ...base, id: 'file:' + item.h + ':' + (item.i ?? ''), item: { kind: 'file', item }, kind: 'other', raw: true, year: null, copies: [libCopy({ kind: 'file', item }, [{ h: item.h, i: item.i }], item.size, null, ctx, { id: item.h + ':' + (item.i ?? ''), quality: item.i == null ? 'a torrent' : 'a file', opens: !item.media })] }
}

/* ------------------------------------------------------------------ a plugin's rows */

const AUDIO_WORD = /(?:^|[\s([._-])(flac|alac|lossless|mp3|m4b|m4a|aac|ogg|opus|wav)(?=$|[\s)\]._-])/i
const BOOK_WORD = /(?:^|[\s([._-])(m4b|audiobook|unabridged|abridged|epub|mobi|azw3|ebook)(?=$|[\s)\]._-])/i
const FILE_END = /\.(?:zip|rar|7z|iso|exe|pdf|txt|img|dmg|apk|tar|gz)$/i
const SEASONS = /(?:^|[\s._(-])(?:s|seasons?[\s._-]*)(\d{1,2})\s?(?:-|–|to)\s?(?:s|season[\s._-]*)?(\d{1,2})(?=$|[\s._)-])/i
/** lossless, mp3, or null for anything else. */
export function formOf (ext) {
  const e = String(ext || '').toUpperCase()
  return LOSSLESS.has(e) || e === 'LOSSLESS' ? 'lossless' : e === 'MP3' ? 'mp3' : null
}
const plainName = s => s.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(AUDIO_WORD, ' ').replace(/\s+/g, ' ').replace(/^[\s\-–]+|[\s\-–]+$/g, '')
const yearIn = s => { const m = /(?:^|[\s([._-])((?:19|20)\d{2})(?=$|[\s)\]._-])/.exec(s); return m ? +m[1] : null }

/** What a bare name says: { kind, title, by, year, season, episode, seasons, res, source, ext, raw }. */
export function readName (name) {
  const s = cut(name).trim()
  if (FILE_END.test(s)) return { kind: 'other', title: s, raw: true }
  const audio = AUDIO_WORD.exec(s)
  if (BOOK_WORD.test(s) || (audio && !/\b\d{3,4}p\b/i.test(s))) {
    const book = BOOK_WORD.test(s)
    const t = plainName(s.replace(BOOK_WORD, ' '))
    const at = t.indexOf(' - ')
    return { kind: book ? 'book' : 'music', title: (at > 0 ? t.slice(at + 3) : t) || s, by: at > 0 ? t.slice(0, at) : null, year: yearIn(s), ext: audio?.[1].toUpperCase() }
  }
  const many = SEASONS.exec(s)
  const pack = many ? null : packOf(s)
  const m = identify(s.replaceAll('/', ' ') + '.mkv', 0, s)
  const video = { res: m.resolution, source: m.source }
  if (many && +many[2] > +many[1] && +many[2] - +many[1] < 60) {
    return { kind: 'show', title: readName(s.slice(0, many.index)).title || s, year: yearIn(s.slice(0, many.index)), seasons: Array.from({ length: +many[2] - +many[1] + 1 }, (_, n) => +many[1] + n), ...video }
  }
  if (m.season != null && m.show) return { kind: 'show', title: m.show, year: m.showYear || null, season: m.season, episode: m.episode ?? null, ...video }
  if (pack?.show) return { kind: 'show', title: pack.show, year: pack.year || null, season: pack.season, episode: null, ...video }
  if (m.title && (m.resolution || (m.year && (m.source || m.vcodec)))) return { kind: 'film', title: m.title, year: m.year || null, ...video }
  // a name with a year and nothing else: a film, as a site's own list writes it
  if (m.title && m.year && /\(\d{4}\)\s*$/.test(s)) return { kind: 'film', title: m.title, year: m.year, ...video }
  return { kind: 'other', title: s, raw: true, year: null }
}

/** What is known here of a plugin's row: is it in the library, on this disk, on a linked Mote, and how does it stream? */
export function stand (work, ctx) {
  const c = work.copies[0]
  if (!c.hash) return work
  const at = standing([{ h: c.hash, i: null }], ctx)
  Object.assign(c, { ...at, from: [...at.from, ...c.from], private: at.private || !!c.row.x.ownTrackers })
  if (!at.here && !at.mote?.on && !c.private) c.health = ctx.health(c.hash, c.size, c.dur)
  return work
}

const IDS = ['imdb', 'tmdb', 'tvdb', 'musicbrainz', 'isbn']
const KNOWN = new WeakMap() // a row is read once, whatever is typed or pressed afterwards
/** source: { id, name, via, sid } of the plugin; row: one of searchResults' items; n: its place in the plugin's answer. */
export function rowWork (row, source, n = 0) {
  let w = KNOWN.get(row)
  if (!w) KNOWN.set(row, w = readRow(row, source, n))
  return { ...w, copies: [{ ...w.copies[0] }] }
}
function readRow (row, source, n) {
  const f = row.fields || {}
  const read = readName(row.title)
  const said = own(GROUP_OF, f.kind) || null
  const kind = said && said !== 'other' ? said : read.kind
  const clean = !said ? read : said === read.kind ? read : { title: cut(row.title) } // a field's title is as its source wrote it
  const title = cut((kind === 'show' ? f.show : f.kind === 'track' ? f.album || f.title : null) || (said && !/[._]\S*[._]/.test(row.title) ? f.title : null) || clean.title || row.title)
  const by = cut(kind === 'music' ? f.albumArtist || f.artist || read.by : kind === 'book' ? f.author || read.by : '') || null
  const season = kind === 'show' ? f.season ?? read.season ?? null : null
  const episode = season == null ? null : f.episode ?? read.episode ?? null
  const ids = {}
  for (const k of IDS) if (f[k]) ids[k] = String(f[k])
  const res = resWord(f.resolution || read.res)
  const ext = f.audioCodec ? String(f.audioCodec) : read.ext
  const form = kind === 'music' || kind === 'book' ? formOf(ext) : null
  const quality = kind === 'music' || kind === 'book' ? join([ext && ext.toUpperCase()]) : join([partWords({ seasons: read.seasons, season, episode }), res, f.source || read.source, f.hdr])
  const note = cut(join([row.subtitle, ...(row.fields ? [] : row.meta || [])])) || null // the fields are said by themselves
  const seeds = Number.isFinite(f.seeders) ? Math.min(WORK_LIMITS.seeds, f.seeders) : null
  const copy = {
    id: row.hash || `${source.id}|${source.sid}|${n}|${cut(row.title)}`,
    hash: row.hash || null,
    size: row.size > 0 ? row.size : null,
    dur: f.runtime || null,
    season,
    episode,
    quality,
    res,
    form,
    lang: f.language || null,
    note,
    link: row.link || null,
    here: null,
    mote: null,
    health: null,
    seeds,
    plays: null,
    private: false,
    inLib: false,
    opens: kind === 'other' || !(row.hash || row.resolvable || row.net),
    from: [{ kind: 'plugin', id: source.id, name: source.name, via: source.via || null }],
    lib: null,
    row: { x: row, pid: source.id, sid: source.sid, n }
  }
  return {
    id: 'row:' + copy.id,
    kind,
    title,
    by,
    also: uniq([row.title, f.originalTitle, f.title, f.episodeTitle && f.show ? `${f.show} ${f.episodeTitle}` : null].filter(x => x && x !== title).map(cut)),
    year: f.year || row.year || clean.year || null,
    ids,
    raw: kind === 'other',
    item: null,
    pic: row.image ? { src: row.image, pid: source.id } : null,
    dur: kind === 'show' ? null : f.runtime || null,
    len: '',
    about: f.summary || null,
    why: [],
    rows: [],
    floor: false,
    n: null,
    copies: [copy]
  }
}

/* ------------------------------------------------------------------ one work, one card */

const nameKey = w => w.kind + '|' + tokens(w.title).join(' ')
/**
 * A torrent just added has no name of its own yet, or the library reads another one in it. The plugin's row of the same hash
 * says which card it belongs to, for what has no name or year here and for what was added from the search (mine: hashes).
 * For any other a plugin's word is not enough. -> names: nameKey -> [{ x: that row, hash }], of: library work -> the row, as: those rows
 */
function kinOf (list, mine) {
  const held = new Map(); const kin = { names: new Map(), of: new Map(), as: new Set() }
  for (const w of list) if (w.item) for (const h of new Set(w.copies.map(c => c.hash))) { if (!held.has(h)) held.set(h, []); held.get(h).push(w) }
  for (const x of list) {
    const hash = !x.item && !x.raw && x.copies[0]?.hash
    const all = hash && held.get(hash)
    if (!all) continue
    const named = all.filter(w => !w.raw); const w = named.length ? named[0] : all[0]
    if ((named.length || all.length) > 1 || kin.of.has(w)) continue // it holds several works, or a row spoke for it already
    if (!w.raw && !mine.has(hash) && !(nameKey(w) === nameKey(x) && !w.year)) continue
    const key = nameKey(x); const same = kin.names.get(key) || []
    if (same.length >= WORK_LIMITS.twins) continue
    same.push({ x, hash }); kin.names.set(key, same); kin.of.set(w, x); kin.as.add(x)
  }
  const late = w => !w.item ? 3 : !kin.of.has(w) ? 0 : w.raw ? 2 : 1 // what has its own name stands first
  return { kin, sorted: kin.of.size ? list.map(w => [late(w), w]).sort((a, b) => a[0] - b[0]).map(x => x[1]) : list }
}
const maker = w => tokens(w.by || '').join(' ')
function sameWork (a, b) {
  for (const k of IDS) if (a.ids[k] && b.ids[k]) return a.ids[k] === b.ids[k]
  const open = a.kind === 'show' || a.kind === 'music' || a.kind === 'book' // said of a film, an unknown year may hide a remake
  if (a.year !== b.year && !(open && (!a.year || !b.year))) return false
  return a.kind === 'film' || a.kind === 'show' || !maker(a) || !maker(b) || maker(a) === maker(b)
}
function addCopy (w, c, byHash) {
  const twin = c.hash && byHash.get(c.hash)
  if (twin && !c.lib) { // a library's torrent may hold several films: each is a copy of its own
    for (const s of c.from) if (!twin.from.some(x => x.kind === s.kind && x.id === s.id)) twin.from.push(s)
    for (const k of ['size', 'dur', 'lang', 'res', 'form', 'seeds', 'note', 'link', 'row']) twin[k] ??= c[k]
    if (c.private && !twin.inLib) { twin.private = true; twin.health = null } // one that keeps its own trackers is enough
    if (c.seeds > twin.seeds) twin.seeds = c.seeds
    if (c.quality && (!twin.quality || (twin.lib?.kind === 'file' && twin.lib.item.i == null))) twin.quality = c.quality // better than "a torrent"
    return
  }
  if (w.copies.length >= WORK_LIMITS.copies) return
  w.copies.push(c)
  if (c.hash && !twin) byHash.set(c.hash, c)
}
/**
 * Works -> works, each once. One that is there keeps its place and its id whatever comes after it, and two that stood
 * apart are never made one later, so what is on screen never goes.
 */
export function gather (list, mine = new Set()) {
  const out = []; const byHash = new Map(); const home = new Map(); const byId = new Map(); const byName = new Map()
  const note = w => {
    for (const k of IDS) if (w.ids[k]) { const id = w.kind + '|' + k + '|' + w.ids[k]; if (!byId.has(id)) byId.set(id, w) }
  }
  const { kin, sorted } = kinOf(list, mine)
  const near = x => (byName.get(nameKey(x)) || []).slice(0, WORK_LIMITS.twins).find(y => sameWork(y, x))
  // a card that holds a library copy which a plugin's row of this very name speaks for
  const akin = x => { const k = (kin.names.get(nameKey(x)) || []).find(k => home.has(k.hash) && sameWork(k.x, x)); return k && home.get(k.hash) }
  for (const x of sorted) {
    const twin = x.copies.find(c => c.hash && !c.lib && home.has(c.hash))
    let w = twin && home.get(twin.hash)
    if (!w && !x.raw) for (const k of IDS) w ||= x.ids[k] ? byId.get(x.kind + '|' + k + '|' + x.ids[k]) : null
    const key = nameKey(x)
    const named = byName.get(key) || []
    const as = x.item ? kin.of.get(x) : x.raw ? null : x
    if (!w && as) w = near(as) || akin(as)
    if (!w) {
      w = { ...x, ids: { ...x.ids }, copies: [] }
      out.push(w)
      if (!x.raw && named.push(w) === 1) byName.set(key, named)
    } else {
      if (x.item || kin.as.has(x)) w.also = uniq([...w.also, x.title, ...x.also])
      for (const k of ['year', 'by', 'pic', 'about', 'dur']) w[k] ||= x[k]
      for (const k of IDS) w.ids[k] ||= x.ids[k]
      if (w.raw && !x.raw) Object.assign(w, { title: x.title, kind: x.kind, raw: false })
    }
    note(w)
    for (const c of x.copies) { addCopy(w, c, byHash); if (c.hash && !home.has(c.hash)) home.set(c.hash, w) }
  }
  return out
}

/* ------------------------------------------------------------------ what was asked, and the order */

// what only a library can answer: no plugin is asked then
const LIBRARY_ONLY = new Set(['is', 'has', 'disk', 'added', 'played', 'health'])
/** q: query.js parse -> does nobody but the library know? */
export const libraryOnly = q => q.filters.some(f => LIBRARY_ONLY.has(f.field)) || q.terms.some(t => t.field === 'file')

/** q: query.js parse() of what was typed -> what a name is measured by, and what a plugin's row must keep to. */
export function askOf (q) {
  const words = q.terms.filter(t => !t.neg && !t.field).map(t => t.raw).join(' ')
  const p = parseQuery(words)
  return { ...p, free: words, any: !p.words.length, q }
}
const inRange = (f, v) => typeof v === 'number' && v >= f.min && v <= f.max
const QKIND = { film: ['movie'], show: ['show'], music: ['music'], other: ['other'] }
// a book that does not say whether it is read or heard may be either
const qkind = (w, f) => own(QKIND, w.kind) || ['book', ...(f.kind === 'ebook' || f.kind === 'audiobook' ? [f.kind] : ['ebook', 'audiobook'])]
/** Does a plugin's copy keep to `kind:`, `year:`, `res:` … of the search? What it does not say is no reason to hide it. */
export function keeps (w, c, q) {
  const f = c.row?.x.fields || {}
  for (const x of q.filters) {
    const v = { kind: qkind(w, f), res: c.res && [normRes(c.res)], source: f.source && [normSource(f.source)], codec: f.videoCodec && [normCodec(f.videoCodec)], year: w.year, size: c.size }[x.field]
    if (v == null) continue
    if ((x.values ? v.some(y => x.values.includes(y)) : inRange(x, v)) === x.neg) return false
  }
  for (const t of q.terms) {
    if (!t.neg && !t.field) continue
    const names = tokens([!t.field || !['artist', 'author'].includes(t.field) || !w.by ? w.title + ' ' + c.row?.x.title : '', !t.field || ['artist', 'author'].includes(t.field) ? w.by : ''].join(' '))
    if (t.tokens.every(a => names.some(b => b.startsWith(a))) === t.neg) return false
  }
  return true
}

/**
 * ask: askOf(); me: { limit, peak }. -> the works, each { ...work, r, copies: [{ ...copy, r }] }, in order.
 * A work its library found some other way (a file's name, a song on it) stands at least in the last tier. What a plugin
 * answered stays although its name does not fit: its site may know why (tier 0).
 * typed: { ask: askOf() of every typed word, at: readTyped()'s } when some of them were taken for filters. A name that holds
 * such a word is not hidden by it (free), and one that is all of them stands first (whole).
 */
export function ranked (works, ask, me = {}, typed = null) {
  const out = []
  for (const w of works) {
    const copies = []; let whole = false
    for (const c of w.copies) {
      if (!c.lib && !keeps(w, c, ask.q)) continue
      // the file's own number is the tie: one and the same work in the same order every time
      const name = { title: w.title, by: w.by, also: w.also, year: w.year, season: c.season ?? null, episode: c.episode ?? null }
      const all = typed ? nameFit(typed.ask, name) : 0
      if (all >= W.tiers[0]) whole = true
      const fit = ask.any ? 1 : Math.max(all, nameFit(ask, name))
      const m = w.floor && c.lib ? Math.max(fit, W.tiers[2]) : fit
      const r = rank(ask, c, me, m)
      if (r.tier > 0 || !c.lib) copies.push({ ...c, r })
    }
    if (!copies.length) continue
    copies.sort((a, b) => b.r.key - a.r.key || (b.size || 0) - (a.size || 0) || (a.id < b.id ? -1 : 1))
    out.push({ ...w, copies, r: copies[0].r, whole, free: typed ? freeOf(w, typed.at) : null, c: { title: w.title, id: w.id, inLib: copies.some(c => c.inLib), copies: copies.length } })
  }
  if (ask.q.sort && ask.q.sort.by !== 'relevance') return sorted(out)
  return out.sort((a, b) => b.whole - a.whole || order(a, b))
}
function freeOf (w, at) {
  const names = new Set([w.title, ...w.also].flatMap(nameWords))
  return new Set(at.filter(x => x.words.every(t => names.has(t))).map(x => x.key))
}
// `sort:`: the library's items stand as its own search ordered them (n), what came from elsewhere after them
function sorted (list) {
  return list.sort((a, b) => (a.n ?? Infinity) - (b.n ?? Infinity) || order(a, b) || 0)
}

const clock = s => { const h = Math.floor(s / 3600); const m = Math.round((s % 3600) / 60); return h ? `${h} h ${two(m)}` : `${m} min` }
/** "Tin Sparrows · 2014 · 11 songs", "1998 · 1 h 52"; 'no details' where a name is all there is. */
export const metaWords = w => w.raw ? 'no details' : join([w.by, w.year, w.len || (w.dur > 59 ? clock(w.dur) : '')])
