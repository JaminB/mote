import * as engine from './engine.js'
import * as lib from './library.js'
import { parseMagnet, buildMagnet, decodeShare, makeShareUrl, DEFAULT_WS_TRACKERS } from './codec.js'
import { parseFile, classifyTorrent, kindOf } from './infer.js'
import { readTags, thumbnail, readRange } from './tags.js'
import { $, h, icon, fmtBytes, fmtSpeed, fmtTime, plural, tileTone, toast, modal, trapFocus } from './ui.js'
import { parseRoute, pivotOf, href, PIVOTS } from './routes.js'
import { keyAction, isTypingTarget, SEEK_STEP, theaterTakesFocus, afterTheaterFocus, rowToRefocus } from './keys.js'

const DEMO = 'magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel&tr=wss%3A%2F%2Ftracker.btorrent.xyz&tr=wss%3A%2F%2Ftracker.openwebtorrent.com&ws=https%3A%2F%2Fwebtorrent.io%2Ftorrents%2F&xs=https%3A%2F%2Fwebtorrent.io%2Ftorrents%2Fsintel.torrent'

const S = {
  live: new Map(), // infohash -> WebTorrent torrent
  connecting: new Map(),
  cur: null, // infohash currently shown
  play: null, // { hash, idx } audio in the dock
  video: null, // { hash, idx } video in the theater
  dl: new Map(), // "hash:idx" -> { written, total, abort }
  start: new Map(), // "hash:idx" -> seconds (from share links)
  autoplay: null // { hash, idx|null } pending from a share link
}
const V = { hash: null, rows: new Map() } // refs into the rendered torrent view
const view = $('#view')
const key = (hash, idx) => hash + ':' + idx
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
const fsa = 'showSaveFilePicker' in window

/* ------------------------------------------------------------------ torrents */

const extraTrackers = list => {
  const d = new Set(DEFAULT_WS_TRACKERS.map(t => t.replace(/\/+$/, '')))
  return [...new Set((list || []).map(t => t.replace(/\/+$/, '')))].filter(t => !d.has(t)).slice(0, 10)
}

function whenReady (t) {
  return new Promise((resolve, reject) => {
    if (t.ready) return resolve(t)
    t.once('ready', () => resolve(t))
    t.once('close', () => reject(new Error('Torrent closed')))
    t.once('error', reject)
  })
}

function attach (t) {
  const hash = t.infoHash
  if (S.live.get(hash) === t) return
  S.live.set(hash, t)
  t.on('error', e => toast('Torrent error: ' + (e.message || e), 'bad'))
  t.on('close', () => { if (S.live.get(hash) === t) S.live.delete(hash) })
  t.__t0 = Date.now()
  whenReady(t).then(onReady).catch(() => {})
}

async function connect (hash) {
  if (S.live.has(hash)) return S.live.get(hash)
  if (S.connecting.has(hash)) return S.connecting.get(hash)
  const p = (async () => {
    let t = await engine.find(hash)
    if (!t) {
      const e = lib.get(hash)
      t = await engine.add(buildMagnet({ hash, name: e?.n, trackers: e?.tr || [] }))
    }
    attach(t)
    return t
  })()
  S.connecting.set(hash, p)
  p.then(() => S.connecting.delete(hash), () => S.connecting.delete(hash))
  return p
}

function onReady (t) {
  const hash = t.infoHash
  const prev = lib.get(hash)
  const files = t.files.map((f, i) => {
    const old = prev?.files?.[i]
    if (old && old.p === f.path && old.l === f.length) return old // keep tags/thumbs we already learned
    return { p: f.path, l: f.length, m: parseFile(f.path, f.length) }
  })
  const cls = classifyTorrent(files)
  lib.upsert(hash, { n: t.name, size: t.length, files, cls, tr: extraTrackers(t.announce) })
  if (S.cur === hash) { renderTorrent(); maybeAutoplay(t) }
  enrichTags(t)
}

function maybeAutoplay (t) {
  const a = S.autoplay
  if (!a || a.hash !== t.infoHash) return
  S.autoplay = null
  const idx = a.idx != null ? a.idx : defaultFile(t.infoHash)
  if (idx == null) return
  if (kindOf(t.files[idx]?.path || '') === 'audio') openFile(t.infoHash, idx)
  else location.hash = `#/t/${t.infoHash}/${idx}`
}

function defaultFile (hash) {
  const files = lib.get(hash)?.files || []
  const best = k => files.map((f, i) => ({ f, i })).filter(x => x.f.m.kind === k).sort((a, b) => b.f.l - a.f.l)
  const v = best('video'); if (v.length) return v[0].i
  const a = files.map((f, i) => ({ f, i })).filter(x => x.f.m.kind === 'audio').sort((x, y) => cmpFiles(x.f, y.f))
  if (a.length) return a[0].i
  const im = best('image'); return im.length ? im[0].i : null
}

const cmpFiles = (a, b) =>
  (a.m.season ?? 0) - (b.m.season ?? 0) || (a.m.episode ?? 0) - (b.m.episode ?? 0) ||
  (a.m.disc ?? 0) - (b.m.disc ?? 0) || (a.m.track ?? 0) - (b.m.track ?? 0) || natural(a.p, b.p)

// Free peers/sockets for torrents nobody is looking at or listening to.
function gc () {
  for (const [hash, t] of S.live) {
    const busy = S.cur === hash || S.play?.hash === hash || S.video?.hash === hash ||
      [...S.dl.keys()].some(k => k.startsWith(hash))
    if (!busy) { S.live.delete(hash); engine.destroy(t) }
  }
}

async function forget (hash) {
  const t = S.live.get(hash)
  if (S.play?.hash === hash) stopAudio()
  if (S.video?.hash === hash) closeTheater(false)
  if (t) { S.live.delete(hash); engine.destroy(t) }
  lib.remove(hash)
}

/* ------------------------------------------------------------- enrich (tags) */

let enriching = new Set()
async function enrichTags (t) {
  const hash = t.infoHash
  if (enriching.has(hash)) return
  enriching.add(hash)
  try {
    // wait for a peer before spending any bandwidth
    for (let i = 0; i < 60 && t.numPeers === 0 && !t.destroyed; i++) await sleep(1000)
    let budget = 60
    for (let i = 0; i < t.files.length && budget > 0 && !t.destroyed; i++) {
      const e = lib.get(hash); const f = e?.files?.[i]
      if (!f || f.m.kind !== 'audio' || f.m.tagged) continue
      while (S.play || S.video) await sleep(2000) // never compete with playback
      if (t.destroyed) break
      budget--
      await applyTags(t, i)
      lib.upsert(hash, { files: e.files })
      if (S.cur === hash) updateRow(hash, i)
    }
  } catch (err) { console.warn('enrich', err) } finally { enriching.delete(hash) }
}
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function applyTags (t, i) {
  const e = lib.get(t.infoHash); const f = e.files[i]
  f.m.tagged = true
  let tags = null
  try { tags = await readTags(t.files[i]) } catch { /* tags are optional */ }
  if (!tags) return
  for (const k of ['title', 'artist', 'album', 'albumArtist', 'track', 'year', 'genre']) if (tags[k]) f.m[k] = tags[k]
  f.m.label = (f.m.track ? String(f.m.track).padStart(2, '0') + ' · ' : '') + f.m.title
  if (tags.picture) {
    const th = await thumbnail(tags.picture)
    if (th) {
      f.th = th
      // album siblings share the cover, store it once on the torrent
      if (!e.th) e.th = th
    }
  }
}

/* ------------------------------------------------------------------- routing */

let lastRoute = null
async function route () {
  const r = parseRoute(location.hash)
  // the entry animation plays once per navigation, not on every re-render of the same view
  if (location.hash !== lastRoute) {
    lastRoute = location.hash
    view.classList.remove('enter'); void view.offsetWidth; view.classList.add('enter')
    clearTimeout(route.t); route.t = setTimeout(() => view.classList.remove('enter'), 400)
  }
  try {
    switch (r.view) {
      case 'pair': return await handlePairing(r.value)
      case 'share': return await handleShare(r.value)
      case 'magnet': return await openMagnet(r.uri)
      case 'torrent': return showTorrent(r.hash, r.idx)
      default: return showSection(r)
    }
  } catch (err) { toast(err.message || String(err), 'bad') }
}

async function handlePairing (str) {
  const [port, token] = str.split('.')
  history.replaceState(null, '', location.pathname + location.search) // the token never lingers in the URL
  try { engine.pair(port, token) } catch (e) { toast(e.message, 'bad'); return showSection(parseRoute('')) }
  await engine.init()
  toast(engine.mode === 'bridge' ? 'Bridge connected' : 'Bridge not reachable. Check that it is running.', engine.mode === 'bridge' ? '' : 'bad')
  renderMode()
  showSection(parseRoute(''))
}

function renderMode () {
  const b = engine.mode === 'bridge'
  const pill = $('#mode')
  pill.replaceChildren(h('span', { class: 'dot ' + (b ? 'live' : '') }), b ? 'bridge' : 'webrtc')
  pill.title = b ? 'Bridge: TCP, uTP and DHT peers' : 'WebRTC peers only. Select for bridge setup.'
  pill.onclick = b ? null : bridgeHelp
}
function bridgeHelp () {
  const close = modal(h('h3', {}, 'Bridge'),
    h('p', {}, 'A browser can only reach WebRTC peers. The bridge is a local program that opens TCP, uTP and DHT connections for this page.'),
    h('p', {}, '1. Start mote-bridge.  2. Open the pairing link it prints.  Fetched data is kept in a temp folder and deleted on exit.'),
    h('div', { class: 'foot' }, h('span', {}, 'Access is limited to this page by a per-run token.'), h('button', { class: 'btn sm', onclick: () => close() }, 'Close')))
}

async function handleShare (str) {
  let s
  try { s = await decodeShare(str) } catch { toast('That share link is damaged.', 'bad'); history.replaceState(null, '', location.pathname); return showSection(parseRoute('')) }
  const cur = lib.get(s.hash)
  lib.upsert(s.hash, { n: cur?.n || s.name, tr: extraTrackers([...(cur?.tr || []), ...s.trackers]) })
  if (s.time && s.file != null) S.start.set(key(s.hash, s.file), s.time)
  if (s.play) S.autoplay = { hash: s.hash, idx: s.file }
  history.replaceState(null, '', location.pathname + location.search + '#/t/' + s.hash)
  return showTorrent(s.hash, null)
}

async function openMagnet (uri) {
  const m = parseMagnet(uri)
  if (!m) return toast('Not a magnet link.', 'bad')
  const cur = lib.get(m.hash)
  lib.upsert(m.hash, { n: cur?.n || m.name, tr: extraTrackers([...(cur?.tr || []), ...m.trackers]) })
  lib.touch(m.hash)
  const target = '#/t/' + m.hash
  if (location.hash === target) return route()
  location.hash = target
}

async function openTorrentFile (file) {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const t = await engine.add(bytes)
    attach(t)
    lib.upsert(t.infoHash, { n: t.name || file.name.replace(/\.torrent$/i, ''), tr: extraTrackers(t.announce) })
    location.hash = '#/t/' + t.infoHash
  } catch (err) {
    toast(/duplicate/i.test(err.message) ? 'That torrent is already open.' : 'Could not read torrent: ' + err.message, 'bad')
  }
}

async function openInput (text) {
  text = (text || '').trim()
  if (!text) return
  if (/^magnet:/i.test(text)) return openMagnet(text)
  if (/^[0-9a-f]{40}$/i.test(text)) return openMagnet('magnet:?xt=urn:btih:' + text)
  if (/#m=/.test(text)) { const u = text.slice(text.indexOf('#m=')); location.hash = u; return }
  toast('Expected a magnet link, info-hash or .torrent file.', 'bad')
}

/* ------------------------------------------------------------------ sections */

// Icon button: the label is both the tooltip and the accessible name.
function ib (name, label, onclick, { cls = '', tip = label, ...rest } = {}) {
  return h('button', { class: ('ib ' + cls).trim(), type: 'button', title: tip, 'aria-label': label, onclick, ...rest }, icon(name))
}
const artStyle = (th, seed) => th ? { backgroundImage: `url(${th})` } : { backgroundColor: tileTone(seed) }
const KIND_LABEL = { movie: 'movie', series: 'series', video: 'video', album: 'album', music: 'music', track: 'track', images: 'photos', other: 'files' }

function renderTabs (r) {
  const on = pivotOf(r)
  $('#tabs').replaceChildren(...PIVOTS.map(([id, label, link]) => h('a', { href: link, 'aria-current': on === id ? 'page' : null }, label)))
}

function showSection (r) {
  S.cur = null; V.hash = null
  closeTheater(false)
  gc()
  renderTabs(r)
  const items = lib.all()
  // Until the catalog lands, the detail routes (movie, show, artist...) show their section's list.
  const pivot = pivotOf(r)
  const kids = pivot === 'movies'
    ? moviesView(items)
    : pivot === 'shows' ? showsView(items) : pivot === 'music' ? musicView(items) : pivot === 'files' ? filesView(items) : homeView(items)
  view.replaceChildren(...kids)
  document.title = pivot === 'home' ? 'Mote' : pivot + ' · Mote'
}
const rerender = () => route()

function openForm () {
  return h('form', { class: 'omni', onsubmit: e => { e.preventDefault(); const i = e.target.q; const v = i.value; i.value = ''; openInput(v) } },
    h('input', { name: 'q', id: 'open-q', placeholder: 'Magnet link or info-hash', 'aria-label': 'Magnet link or info-hash', autocomplete: 'off', spellcheck: 'false' }),
    h('button', { class: 'btn', type: 'submit' }, 'open'))
}
const chooseFile = () => $('#file-input').click()

function homeView (items) {
  if (!items.length) {
    return [h('section', { class: 'welcome' }, openForm(),
      h('p', { class: 'hint' }, 'Drop a .torrent anywhere · ',
        h('button', { class: 'link', type: 'button', onclick: chooseFile }, 'choose file'), ' · ',
        h('button', { class: 'link', type: 'button', onclick: () => openMagnet(DEMO) }, 'load sample (Sintel)')))]
  }
  const recent = items.slice(0, 12)
  return [h('section', { class: 'shelf' },
    h('div', { class: 'sec-h' }, h('h2', {}, 'recent'), items.length > recent.length && h('a', { class: 'link more', href: href.list('files') }, 'all files')),
    h('div', { class: 'grid' }, recent.map(tile)))]
}

function filesView (items) {
  return [h('section', { class: 'shelf' },
    h('div', { class: 'sec-h' }, h('h2', {}, 'files'), items.length > 0 && h('span', { class: 'n' }, plural(items.length, 'torrent'))),
    items.length
      ? h('div', { class: 'grid' }, items.map(tile))
      : h('p', { class: 'empty' }, 'No torrents. Open a magnet link or .torrent file.')),
  items.length > 0 && libraryFooter()].filter(Boolean)
}

function tile (e) {
  const k = e.cls?.kind || 'other'
  const name = e.n || 'Waiting for metadata ' + e.h.slice(0, 8)
  return h('div', { class: 'tile' },
    h('a', { href: href.torrent(e.h) },
      h('div', { class: 'art', style: artStyle(e.th, e.h) },
        !e.th && h('span', { class: 'tt', 'aria-hidden': 'true' }, name),
        e.files && h('span', { class: 'badge' }, KIND_LABEL[k])),
      // Without art the title is already drawn inside the tile; keep this one for screen readers only.
      h('div', { class: e.th ? 't' : 't vh' }, name),
      h('div', { class: 's' }, e.files ? [e.cls?.detail, fmtBytes(e.size)].filter(Boolean).join(' · ') : 'No file list yet')),
    ib('close', 'Remove ' + name, () => { forget(e.h); rerender(); view.focus(); toast('Removed') }, { cls: 'x', tip: 'Remove' }))
}

function libraryFooter () {
  const u = lib.usage()
  const importLib = () => {
    const i = h('input', { type: 'file', accept: '.json', onchange: async () => { try { toast(`Imported ${await lib.importJSON(await i.files[0].text())} entries`); rerender() } catch { toast('Not a library export', 'bad') } } })
    i.click()
  }
  return h('footer', { class: 'fine' },
    `${plural(u.count, 'torrent')} · ${(u.bytes / 1024).toFixed(1)} KB of ~5 MB local storage · `,
    h('button', { class: 'link', type: 'button', onclick: exportLib }, 'export'), ' · ',
    h('button', { class: 'link', type: 'button', onclick: importLib }, 'import'))
}
async function exportLib () {
  const a = h('a', { href: URL.createObjectURL(new Blob([await lib.exportJSON()], { type: 'application/json' })), download: 'mote-library.json' })
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}

function mediaItems (items, kind) {
  const out = []
  for (const e of items) (e.files || []).forEach((f, i) => { if (f.m.kind === kind) out.push({ e, f, i }) })
  return out
}
// The title is the row's single link or button; CSS stretches it over the row.
function mediaRow (x, sub) {
  const m = x.f.m
  const title = m.kind === 'video' ? (m.season != null ? `E${String(m.episode).padStart(2, '0')} · ${m.title === m.show ? 'Episode ' + m.episode : m.title}` : m.label) : m.label
  const play = () => playFromList(x.e.h, x.i, m.kind)
  return h('div', { class: 'row' },
    h('div', { class: 'ficon ' + m.kind, style: x.f.th ? { backgroundImage: `url(${x.f.th})` } : null }, !x.f.th && icon(m.kind)),
    h('div', { class: 'rmain' },
      m.kind === 'audio' ? h('button', { class: 'rt', type: 'button', onclick: play }, title) : h('a', { class: 'rt', href: href.torrent(x.e.h, x.i) }, title),
      h('div', { class: 'rs' }, sub, m.dur && h('span', {}, fmtTime(m.dur)), h('span', {}, fmtBytes(x.f.l)))),
    h('div', { class: 'ract' }, ib('play', 'Play ' + title, play, { cls: 'go', tip: 'Play' })))
}
function playFromList (hash, idx, kind) {
  if (kind === 'audio') { location.hash = href.torrent(hash); setTimeout(() => openFile(hash, idx), 50) } else location.hash = href.torrent(hash, idx)
}

function videoItems (items) {
  const shows = new Map(); const movies = []
  for (const x of mediaItems(items, 'video')) {
    if (x.f.m.season != null) {
      const k = (x.f.m.show || x.f.m.title).toLowerCase()
      if (!shows.has(k)) shows.set(k, { name: x.f.m.show || x.f.m.title, eps: [] })
      shows.get(k).eps.push(x)
    } else movies.push(x)
  }
  return { shows: [...shows.values()].sort((a, b) => natural(a.name, b.name)), movies }
}
const heading = (label, n) => h('div', { class: 'sec-h' }, h('h2', {}, label), n > 0 && h('span', { class: 'n' }, n))

function moviesView (items) {
  const { movies } = videoItems(items)
  if (!movies.length) return [heading('movies'), h('p', { class: 'empty' }, 'No movies.')]
  return [heading('movies', movies.length),
    h('section', { class: 'group' }, h('div', { class: 'list' }, movies.sort((a, b) => natural(a.f.m.title, b.f.m.title)).map(x =>
      mediaRow(x, [x.f.m.year && h('span', {}, x.f.m.year), chip(x.f.m.resolution), chip(x.f.m.source)]))))]
}

function showsView (items) {
  const { shows } = videoItems(items)
  if (!shows.length) return [heading('shows'), h('p', { class: 'empty' }, 'No shows.')]
  const out = [heading('shows', shows.length)]
  for (const s of shows) {
    s.eps.sort((a, b) => cmpFiles(a.f, b.f))
    const seasons = new Set(s.eps.map(x => x.f.m.season))
    const th = s.eps.find(x => x.f.th)?.f.th || s.eps[0].e.th
    out.push(h('section', { class: 'group' },
      h('header', {}, h('div', { class: 'ficon video', style: artStyle(th, s.eps[0].e.h) }),
        h('div', {}, h('h3', {}, s.name), h('p', {}, `${plural(seasons.size, 'season')} · ${plural(s.eps.length, 'episode')}`))),
      h('div', { class: 'list' }, s.eps.map(x => mediaRow(x, [chip('S' + String(x.f.m.season).padStart(2, '0')), chip(x.f.m.resolution)])))))
  }
  return out
}

function musicView (items) {
  const tr = mediaItems(items, 'audio')
  if (!tr.length) return [heading('music'), h('p', { class: 'empty' }, 'No music.')]
  const artists = new Map()
  for (const x of tr) {
    const a = x.f.m.albumArtist || x.f.m.artist || 'Unknown artist'
    const al = x.f.m.album || 'Unknown album'
    if (!artists.has(a)) artists.set(a, new Map())
    const albums = artists.get(a)
    if (!albums.has(al)) albums.set(al, [])
    albums.get(al).push(x)
  }
  const out = [heading('music', artists.size)]
  for (const [artist, albums] of [...artists].sort((a, b) => natural(a[0], b[0]))) {
    for (const [album, list] of albums) {
      list.sort((a, b) => cmpFiles(a.f, b.f))
      const th = list.find(x => x.f.th)?.f.th || list[0].e.th
      const yr = list.find(x => x.f.m.year)?.f.m.year
      out.push(h('section', { class: 'group music' },
        h('header', {}, h('div', { class: 'ficon audio', style: artStyle(th, list[0].e.h) }),
          h('div', {}, h('h3', {}, album), h('p', {}, [artist, yr, plural(list.length, 'track')].filter(Boolean).join(' · ')))),
        h('div', { class: 'list' }, list.map(x => mediaRow(x, [x.f.m.artist && x.f.m.artist !== artist && h('span', {}, x.f.m.artist), chip(x.f.m.genre)])))))
    }
  }
  return out
}

/* ------------------------------------------------------------- torrent view */

function showTorrent (hash, idx) {
  renderTabs({ view: 'torrent' })
  const same = V.hash === hash && S.cur === hash
  S.cur = hash
  gc()
  if (!lib.has(hash)) lib.upsert(hash, {})
  lib.touch(hash)
  if (!same) renderTorrent()
  connect(hash).then(t => { if (S.cur === hash) { renderTorrent(); if (t.ready) maybeAutoplay(t) } }).catch(err => toast('Could not start torrent: ' + (err.message || err), 'bad'))
  if (idx != null) openFile(hash, idx)
  else if (S.video) closeTheater(false)
}

function treeOf (files) {
  const root = { dirs: new Map(), files: [] }
  files.forEach((f, i) => {
    const parts = f.p.split('/'); parts.pop()
    let n = root
    for (const d of parts) { if (!n.dirs.has(d)) n.dirs.set(d, { dirs: new Map(), files: [] }); n = n.dirs.get(d) }
    n.files.push({ f, i })
  })
  let top = root; let name = ''
  while (!top.files.length && top.dirs.size === 1) { [name, top] = [...top.dirs][0] }
  return { top, name }
}

function renderTorrent () {
  const hash = S.cur; if (!hash) return
  const e = lib.get(hash) || { h: hash }
  const t = S.live.get(hash)
  const focused = document.activeElement?.closest?.('.row[data-idx]')
  // the rows on screen are V.hash's, which is another torrent's while the view is switching
  if (focused && view.contains(focused) && V.hash === hash) wantRowFocus = { hash, idx: +focused.dataset.idx }
  V.hash = hash; V.rows.clear()
  const k = e.cls?.kind || 'other'
  const name = e.n || t?.name || 'Waiting for metadata'
  document.title = (e.n || 'Torrent') + ' · Mote'

  V.dot = h('span', { class: 'dot', 'aria-hidden': 'true' }); V.status = h('span', {}, 'Connecting…')
  V.peers = h('b', {}, '0'); V.down = h('b', {}, '0 B/s'); V.up = h('b', {}, '0 B/s'); V.cache = h('b', {}, '0 B')
  V.notice = h('div', { class: 'notice', hidden: true })
  const arrow = (glyph, word) => [h('span', { 'aria-hidden': 'true' }, glyph + ' '), h('span', { class: 'sr' }, word + ' ')]
  const stats = h('div', { class: 'stats' },
    h('span', {}, V.dot, V.status), h('span', {}, 'peers ', V.peers), h('span', {}, arrow('↓', 'down'), V.down), h('span', {}, arrow('↑', 'up'), V.up), h('span', {}, 'cached ', V.cache))

  const mediaCount = (e.files || []).filter(f => f.m.kind === 'video' || f.m.kind === 'audio').length
  const actions = h('div', { class: 'actions' },
    mediaCount > 0 && h('button', { class: 'btn', type: 'button', onclick: () => { const i = defaultFile(hash); if (i != null) playFromList(hash, i, e.files[i].m.kind) } }, [icon('play'), 'play']),
    h('button', { class: 'btn sec', type: 'button', onclick: () => openShare(hash, null) }, [icon('share'), 'share']),
    e.files && 'showDirectoryPicker' in window && h('button', { class: 'btn sec', type: 'button', onclick: () => saveAll(hash) }, [icon('download'), 'save all']),
    h('button', { class: 'btn sec', type: 'button', onclick: () => { forget(hash); location.hash = href.list('files'); toast('Removed') } }, [icon('trash'), 'remove']))

  const head = h('div', { class: 'thead' },
    h('h1', { class: 'display' }, name),
    h('div', { class: 'sub' }, e.files && h('span', {}, KIND_LABEL[k]), e.cls?.detail && h('span', {}, e.cls.detail), e.size && h('span', {}, fmtBytes(e.size)), h('span', { class: 'mono', title: e.h }, e.h.slice(0, 12))),
    actions)

  const filesBox = h('div', { class: 'files' })
  if (e.files) {
    const { top, name: root } = treeOf(e.files)
    const many = e.files.length > 80
    const build = (node, label, open) => {
      const body = [
        ...[...node.dirs].sort((a, b) => natural(a[0], b[0])).map(([n, d]) => build(d, n, !many)),
        ...node.files.sort((a, b) => cmpFiles(a.f, b.f)).map(x => fileRow(hash, x.i, x.f))
      ]
      if (label == null) return h('div', { class: 'tree' }, body)
      return h('details', { open }, h('summary', {}, icon('folder'), ' ', label), h('div', { class: 'tree' }, body))
    }
    if (root) filesBox.append(h('div', { class: 'rootdir' }, icon('folder'), ' ', root))
    filesBox.append(build(top, null))
  } else {
    filesBox.append(h('p', { class: 'empty' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), 'Waiting for file list'))
  }
  view.replaceChildren(
    h('a', { class: 'back', href: href.list('files') }, icon('back'), ' files'), head, stats, V.notice, filesBox,
    h('footer', { class: 'fine' }, 'Streamed data is temporary and discarded on exit. Only downloads are saved.'))
  const refocus = rowToRefocus(wantRowFocus, hash)
  if (refocus != null && theater.hidden && $('#modal').hidden && (document.activeElement === document.body || document.activeElement === view)) focusRow(refocus)
  updateLive()
}

function chip (x) { return x ? h('span', { class: 'chip' }, x) : null }

function fileRow (hash, idx, f) {
  const m = f.m
  const playable = m.kind === 'video' || m.kind === 'audio' || m.kind === 'image' || (m.kind === 'text' && f.l < 1 << 20)
  const name = f.p.split('/').pop()
  const title = (m.kind === 'video' || m.kind === 'audio') ? m.label : name
  const subs = []
  if (m.kind === 'video') subs.push(chip(m.resolution), chip(m.source), chip(m.vcodec), chip(m.hdr), m.dur && h('span', {}, fmtTime(m.dur)))
  if (m.kind === 'audio') subs.push(m.artist && h('span', {}, m.artist), m.album && h('span', {}, m.album), m.year && h('span', {}, m.year), m.dur && h('span', {}, fmtTime(m.dur)))
  const bar = h('i')
  const play = () => playFromList(hash, idx, m.kind)
  const media = m.kind === 'video' || m.kind === 'audio'
  let main
  if (!playable) main = h('div', { class: 'rt', title: f.p }, title)
  else if (m.kind === 'audio') main = h('button', { class: 'rt', type: 'button', title: f.p, onclick: play }, title)
  else main = h('a', { class: 'rt', title: f.p, href: href.torrent(hash, idx) }, title)
  const row = h('div', { class: 'row', data: { idx } },
    h('div', { class: 'ficon ' + m.kind, style: f.th ? { backgroundImage: `url(${f.th})` } : null }, !f.th && icon(m.kind in { video: 1, audio: 1, image: 1, text: 1 } ? m.kind : 'file')),
    h('div', { class: 'rmain' }, main,
      h('div', { class: 'rs' }, title !== name && h('span', {}, name), h('span', {}, fmtBytes(f.l)), subs)),
    h('div', { class: 'ract' },
      playable && ib(media ? 'play' : 'image', (media ? 'Play ' : 'Preview ') + title, play, { cls: 'go', tip: media ? 'Play' : 'Preview' }),
      ib('link', 'Share link to ' + name, () => openShare(hash, idx), { tip: 'Share link' }),
      ib('download', 'Download ' + name, () => saveFile(hash, idx), { tip: 'Download' })),
    h('div', { class: 'bar' }, bar))
  V.rows.set(idx, { row, bar })
  if (S.play?.hash === hash && S.play.idx === idx) row.classList.add('now')
  return row
}

function updateRow (hash, idx) {
  if (S.cur !== hash || V.hash !== hash) return
  const old = V.rows.get(idx); const e = lib.get(hash)
  if (!old || !e?.files?.[idx]) return
  const fresh = fileRow(hash, idx, e.files[idx])
  old.row.replaceWith(fresh)
  updateLive()
}

function updateLive () {
  const hash = S.cur
  if (hash && V.hash === hash && V.status) {
    const t = S.live.get(hash)
    if (t) {
      V.peers.textContent = t.numPeers
      V.down.textContent = fmtSpeed(t.downloadSpeed)
      V.up.textContent = fmtSpeed(t.uploadSpeed)
      V.cache.textContent = fmtBytes(t.downloaded)
      const live = t.numPeers > 0 || (t.ready && t.files?.some(f => f.progress > 0))
      V.dot.className = 'dot ' + (live ? 'live' : 'wait')
      V.status.textContent = t.ready ? (live ? 'Connected' : 'Searching for peers') : 'Waiting for metadata'
      const waited = (Date.now() - (t.__t0 || Date.now())) / 1000
      V.notice.hidden = !(t.numPeers === 0 && waited > 25)
      if (!V.notice.hidden && !V.notice.firstChild) {
        V.notice.textContent = engine.mode === 'bridge' ? 'No peers yet. The swarm may be inactive.' : 'No WebRTC peers yet. Swarms with only TCP/UDP peers need the bridge.'
      }
    } else {
      V.dot.className = 'dot'; V.status.textContent = S.connecting.has(hash) ? 'Connecting…' : 'Offline · saved file list'
    }
    for (const [idx, { row, bar }] of V.rows) {
      const d = S.dl.get(key(hash, idx))
      const f = t?.ready ? t.files[idx] : null
      const p = d ? d.written / (d.total || 1) : (f ? f.progress : 0)
      bar.style.width = (p * 100).toFixed(1) + '%'
      bar.parentNode.style.opacity = (!d && p >= 1 && f && f.length < 1e6) ? 0 : 1
      row.classList.toggle('now', S.play?.hash === hash && S.play.idx === idx)
    }
  }
}
setInterval(updateLive, 1000)

/* ----------------------------------------------------------------- playback */

async function openFile (hash, idx) {
  const e = lib.get(hash)
  const known = e?.files?.[idx]
  if (known?.m.kind === 'video' || known?.m.kind === 'image' || known?.m.kind === 'text') openTheater(hash, idx)
  let t
  try { t = await connect(hash); await whenReady(t) } catch (err) { toast('Could not connect: ' + (err.message || err), 'bad'); closeTheater(true); return }
  const f = t.files[idx]
  if (!f) { toast('That file isn’t in this torrent.', 'bad'); closeTheater(true); return }
  const kind = kindOf(f.path)
  if (kind === 'audio') return playAudio(t, idx)
  if (kind === 'video' || kind === 'image' || kind === 'text') return fillTheater(t, idx, kind)
  closeTheater(true)
  toast('No preview for this file type. Download it instead.')
}

/* ---- video / image / text theater ---- */
const theater = $('#theater')
let tv = null // { video, hash, idx, saveAt, thumbed }
let theaterOpener = null // focus returns here when the theater closes
let untrapTheater = null

function openTheater (hash, idx) {
  disposeTheater()
  const e = lib.get(hash); const f = e.files[idx]
  S.video = { hash, idx }
  const spin = h('div', { class: 'buffer', role: 'status' }, h('div', { class: 'spin' }), h('span', {}, 'Searching for peers'))
  tv = { hash, idx, spin, stage: h('div', { class: 'stage' }, spin) }
  tv.status = h('span', {})
  tv.fixBtn = h('button', { class: 'btn sec sm', type: 'button', title: 'Convert the audio track on this device. Needed for AC3/DTS, which browsers cannot decode.', onclick: () => fixAudio(tv) }, 'fix audio')
  tv.prev = ib('prev', 'Previous', () => step(-1), { tip: 'Previous (p)' })
  tv.next = ib('next', 'Next', () => step(1), { tip: 'Next (n)' })
  const close = ib('close', 'Close', () => closeTheater(true), { tip: 'Close (Esc)' })
  theater.replaceChildren(
    h('header', {}, close,
      h('div', { style: { minWidth: 0, flex: 1 } }, h('h2', { id: 'theater-title' }, f.m.label || f.p.split('/').pop()), h('div', { class: 'rs' }, h('span', {}, e.n), chip(f.m.resolution), chip(f.m.source), chip(f.m.vcodec))),
      h('div', { class: 'ract' }, tv.prev, tv.next,
        ib('link', 'Share', () => openShare(hash, idx, tv.video && tv.video.currentTime > 5 ? tv.video.currentTime : 0)),
        ib('download', 'Download', () => saveFile(hash, idx)))),
    tv.stage, h('footer', {},
      f.m.kind === 'video' && tv.fixBtn,
      tv.status,
      h('span', { style: { marginLeft: 'auto' } }, f.m.show ? `${f.m.show} · S${f.m.season}E${f.m.episode} · ` : '', fmtBytes(f.l))))
  if (theater.hidden) {
    theaterOpener = document.activeElement
    untrapTheater = trapFocus(theater)
  }
  theater.hidden = false
  document.body.style.overflow = 'hidden'
  // not while a dialog is open above us: its close handler hands focus over (ui.js modal).
  // Focus goes to the theater itself, not to a button in it: a focused button owns Space and
  // swallows the arrows (keys.js onControl), so Space would close the player instead of pausing it.
  if (theaterTakesFocus(theater.contains(document.activeElement), !$('#modal').hidden)) theater.focus()
  syncStep()
}

function siblings (hash, idx) {
  const e = lib.get(hash); const kind = e?.files?.[idx]?.m.kind
  const list = (e?.files || []).map((f, i) => ({ f, i })).filter(x => x.f.m.kind === kind).sort((a, b) => cmpFiles(a.f, b.f))
  return { list, at: list.findIndex(x => x.i === idx) }
}
function syncStep () {
  if (!tv) return
  const { list, at } = siblings(tv.hash, tv.idx)
  tv.prev.disabled = at <= 0; tv.next.disabled = at < 0 || at >= list.length - 1
}
function step (d) {
  if (!tv) return
  const { list, at } = siblings(tv.hash, tv.idx)
  const n = list[at + d]
  if (n) location.hash = `#/t/${tv.hash}/${n.i}`
}

async function fillTheater (t, idx, kind) {
  if (!tv || tv.hash !== t.infoHash || tv.idx !== idx) openTheater(t.infoHash, idx)
  const f = t.files[idx]
  const url = f.streamURL
  const mine = tv
  if (kind === 'image') {
    const img = h('img', { src: url, alt: f.name })
    img.onload = () => mine.spin.remove()
    mine.stage.append(img); return
  }
  if (kind === 'text') {
    try { const b = await readRange(f, 0, 1 << 20, 30000); mine.spin.remove(); mine.stage.append(h('pre', {}, new TextDecoder().decode(b))) } catch { toast('Could not read file', 'bad') }
    return
  }
  if (mine.video) return
  const v = h('video', { controls: true, playsinline: true, preload: 'auto', crossorigin: 'anonymous' })
  mine.video = v
  gate(mine, 'Checking audio…')
  // nothing may start before we know the audio is usable (or the converted audio is ahead)
  v.addEventListener('play', () => { if (mine.gate && !mine.player) v.pause() })
  v.addEventListener('waiting', () => { if (!mine.gate) { mine.spin.lastChild.textContent = 'Buffering…'; mine.spin.style.display = '' } })
  v.addEventListener('playing', () => {
    if (!mine.gate) mine.spin.style.display = 'none'
    if (!mine.watch) mine.watch = setInterval(() => watchAudio(t, idx, v, mine), 1000)
  })
  v.addEventListener('canplay', () => { if (!mine.gate) mine.spin.style.display = 'none' })
  v.addEventListener('error', () => {
    mine.gate = false
    mine.spin.style.display = ''
    mine.spin.firstChild.className = ''
    mine.spin.lastChild.textContent = 'This browser cannot play .' + (f.name.split('.').pop() || '?') + ' files. Download to play elsewhere.'
  })
  v.addEventListener('loadedmetadata', () => {
    const e = lib.get(t.infoHash); const rec = e?.files?.[idx]
    if (rec) { rec.m.dur = Math.round(v.duration); rec.m.w = v.videoWidth; rec.m.h = v.videoHeight; if (!rec.m.resolution && v.videoHeight) rec.m.resolution = v.videoHeight + 'p'; lib.upsert(t.infoHash, { files: e.files }) }
    const start = S.start.get(key(t.infoHash, idx)) ?? e?.pos?.[idx]?.[0] ?? 0
    if (start > 10 && start < v.duration - 15) v.currentTime = start
    S.start.delete(key(t.infoHash, idx))
  })
  v.addEventListener('timeupdate', () => {
    const now = Date.now()
    if (!mine.saveAt || now - mine.saveAt > 5000) { mine.saveAt = now; lib.setProgress(t.infoHash, idx, v.currentTime, v.duration) }
    if (!mine.thumbed && v.currentTime > 3 && v.videoWidth) { mine.thumbed = true; captureThumb(t.infoHash, idx, v) }
  })
  v.addEventListener('ended', () => { lib.setProgress(t.infoHash, idx, v.duration, v.duration); const { list, at } = siblings(t.infoHash, idx); if (list[at + 1]) step(1) })
  v.src = url
  mine.stage.prepend(v)
  loadSubtitles(t, idx, v)

  // Decide BEFORE anything plays whether the browser can decode this file's audio.
  const verdict = await probeAudio(url)
  if (tv !== mine) return
  if (verdict === 'silent' || (verdict === 'unknown' && BAD_AUDIO.test(f.path))) {
    const a = lib.get(t.infoHash)?.files?.[idx]?.m.acodec
    toast(`Audio${a ? ' (' + a + ')' : ''} is not decodable in browsers. Converting; playback starts when ready.`)
    fixAudio(mine, true)
  } else {
    ungate(mine)
    v.play().catch(() => {}) // may be blocked without a user gesture; controls stay visible
  }
}

function gate (mine, text) {
  mine.gate = true
  mine.spin.style.display = ''
  mine.spin.firstChild.className = 'spin'
  mine.spin.lastChild.textContent = text
}
function ungate (mine) {
  mine.gate = false
  mine.spin.style.display = 'none'
}

// Play the file muted in a hidden element for a moment and see whether any audio gets decoded.
// Chromium: webkitAudioDecodedByteCount; Firefox: mozHasAudio. 'unknown' elsewhere.
async function probeAudio (url, maxMs = 9000) {
  const p = document.createElement('video')
  const moz = 'mozHasAudio' in p
  if (p.webkitAudioDecodedByteCount === undefined && !moz) return 'unknown'
  p.muted = true; p.preload = 'auto'; p.crossOrigin = 'anonymous'; p.playsInline = true
  p.style.cssText = 'position:fixed;left:-9999px;width:2px;height:2px;opacity:0;pointer-events:none'
  document.body.append(p)
  try {
    p.src = url
    await p.play().catch(() => {})
    const t0 = Date.now()
    while (Date.now() - t0 < maxMs) {
      await sleep(250)
      if (p.error) return 'unknown'
      if (moz) { if (p.readyState >= 1) return p.mozHasAudio ? 'ok' : 'silent'; continue }
      if (p.webkitAudioDecodedByteCount > 0) return 'ok'
      if (p.currentTime > 1.5) return 'silent' // 1.5 s of video decoded and not one byte of audio
    }
    return 'unknown'
  } finally { p.pause(); p.removeAttribute('src'); p.load(); p.remove() }
}

// Mid-playback safety net (probe inconclusive, or the audio vanished later).
const BAD_AUDIO = /\b(ac3|eac3|e-ac3|dd5\.?1|ddp|dts|truehd|atmos)\b/i
function watchAudio (t, idx, v, mine) {
  if (tv !== mine) return clearInterval(mine.watch)
  if (mine.fixing || mine.player || mine.autoTried || mine.gate || v.paused || v.currentTime < 3) return
  let silent
  if (v.webkitAudioDecodedByteCount !== undefined) silent = v.webkitAudioDecodedByteCount === 0
  else if (v.mozHasAudio === false) silent = true
  else silent = BAD_AUDIO.test(t.files[idx]?.path || '')
  if (!silent) { if (v.currentTime > 12) clearInterval(mine.watch); return }
  mine.autoTried = true; clearInterval(mine.watch)
  toast('No decodable audio. Paused while it is converted.')
  fixAudio(mine, false)
}

// Copy the file into temporary OPFS, then PcmPlayer (ffmpeg.wasm) converts its first audio track chunk by chunk.
// Video + audio are held until ~20 s of converted audio is ahead of the playhead, and held again if it runs low.
async function fixAudio (mine, auto = false) {
  if (!mine?.video) return
  if (mine.fixing) { mine.abort?.abort(); mine.player?.destroy(); mine.player = null; return }
  if (mine.player) return toast('Audio is already converted.')
  const v = mine.video; const hash = mine.hash; const idx = mine.idx
  const f = S.live.get(hash)?.files?.[idx]
  if (!f) return
  const wantPlay = auto || !v.paused
  const say = s => {
    if (tv !== mine) return
    mine.status.textContent = s
    if (s) { mine.spin.style.display = ''; mine.spin.lastChild.textContent = s } else if (!mine.gate) mine.spin.style.display = 'none'
  }
  mine.fixing = true; mine.fixBtn.textContent = 'cancel'; mine.fixBtn.classList.add('sec')
  gate(mine, 'Preparing audio…')
  if (!v.paused) v.pause()
  let ok = false
  try {
    if (v.readyState < 1) await new Promise(r => v.addEventListener('loadedmetadata', r, { once: true }))
    const fx = await import('./fixaudio.js')
    const root = await navigator.storage.getDirectory()
    mine.opfsName = `fx-${hash.slice(0, 8)}-${idx}`
    const fh = await root.getFileHandle(mine.opfsName, { create: true })
    const w = await fh.createWritable()
    mine.abort = new AbortController()
    let n = 0
    say('Preparing audio… copying 0%')
    const counter = new TransformStream({ transform (c, ctl) { n += c.length; say(`Preparing audio… copying ${Math.floor(n / f.length * 100)}%`); ctl.enqueue(c) } })
    await f.stream().pipeThrough(counter).pipeTo(w, { signal: mine.abort.signal })
    const file = await fh.getFile()
    say('Preparing audio… loading converter (first use, ~32 MB)')
    const player = new fx.PcmPlayer(file, v, say)
    mine.player = player
    player.onFail = err => { if (tv === mine && !/terminate/i.test(err.message || '')) toast('Could not fix audio: ' + (err.message || err), 'bad') }
    await player.start(wantPlay) // resolves when enough audio is ready and playback has been released
    ok = !player.closed
  } catch (err) {
    if (tv === mine && err.name !== 'AbortError' && !/terminate/i.test(err.message || '')) toast('Could not fix audio: ' + (err.message || err), 'bad')
  } finally {
    mine.fixing = false
    if (!ok) mine.player = null
    if (tv === mine) {
      ungate(mine)
      mine.fixBtn.textContent = ok ? 'audio fixed' : 'fix audio'
      mine.fixBtn.disabled = ok
      if (ok) mine.status.textContent = ''
      else { mine.status.textContent = ''; if (wantPlay) v.play().catch(() => {}) } // give up gracefully: silent playback beats a frozen video
    }
  }
}

function captureThumb (hash, idx, v) {
  try {
    const c = document.createElement('canvas'); const s = 220 / v.videoWidth
    c.width = 220; c.height = Math.round(v.videoHeight * s)
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height)
    const th = c.toDataURL('image/jpeg', 0.6)
    const e = lib.get(hash); if (!e?.files?.[idx]) return
    e.files[idx].th = th; if (!e.th) e.th = th
    lib.upsert(hash, { files: e.files })
  } catch { /* best effort */ }
}

async function loadSubtitles (t, idx, v) {
  const f = t.files[idx]
  const dir = f.path.slice(0, f.path.lastIndexOf('/') + 1)
  const stem = f.path.replace(/\.[^.]+$/, '')
  const subs = t.files.filter(x => /\.(srt|vtt)$/i.test(x.path) && x.path.startsWith(dir) && x.length < 2e6)
  const pick = subs.filter(x => x.path.startsWith(stem)).concat(subs.length && t.files.filter(x => kindOf(x.path) === 'video').length === 1 ? subs : []).slice(0, 4)
  for (const s of pick) {
    try {
      let txt = new TextDecoder().decode(await readRange(s, 0, s.length - 1, 15000))
      if (!/^WEBVTT/.test(txt)) txt = 'WEBVTT\n\n' + txt.replace(/\r/g, '').replace(/(\d\d:\d\d:\d\d),(\d{3})/g, '$1.$2')
      const url = URL.createObjectURL(new Blob([txt], { type: 'text/vtt' }))
      const lang = (s.name.match(/\.([a-z]{2,3})\.(srt|vtt)$/i) || [])[1] || 'en'
      v.append(h('track', { kind: 'subtitles', src: url, label: s.name.replace(/\.[^.]+$/, '').split('/').pop().slice(-24), srclang: lang, default: s === pick[0] }))
    } catch { /* best effort */ }
  }
}

function disposeTheater () {
  if (!tv) return
  clearInterval(tv.watch)
  tv.abort?.abort()
  tv.player?.destroy()
  if (tv.fixing) import('./fixaudio.js').then(fx => fx.cancel())
  if (tv.opfsName) { const n = tv.opfsName; navigator.storage.getDirectory().then(r => r.removeEntry(n)).catch(() => {}) }
  if (tv.video) { tv.video.pause(); tv.video.removeAttribute('src'); tv.video.load() }
  tv = null
}
// A torrent view re-render replaces every row, which drops keyboard focus to the document. Remember
// which file's row should have it and put it back after each render, until the user moves on.
let wantRowFocus = null // { hash, idx }
function focusRow (idx) {
  const el = V.rows.get(idx)?.row.querySelector('.go, a[href], button')
  if (!el || !document.contains(el)) return false
  el.focus(); return true
}
for (const type of ['keydown', 'pointerdown']) addEventListener(type, () => { wantRowFocus = null }, true)

function closeTheater (navigate) {
  const had = !theater.hidden
  const idx = tv?.idx; const shown = tv?.hash
  disposeTheater()
  theater.hidden = true; theater.replaceChildren()
  document.body.style.overflow = ''
  S.video = null
  untrapTheater?.(); untrapTheater = null
  if (had) {
    const back = theaterOpener; theaterOpener = null
    const alive = !!back && back !== document.body && document.contains(back)
    const to = afterTheaterFocus(alive, idx != null && V.rows.has(idx))
    if (to === 'opener') back.focus()
    else if (to === 'row') focusRow(idx)
    else view.focus()
    wantRowFocus = idx != null ? { hash: shown, idx } : null // the view re-renders after navigation and when metadata arrives
  }
  if (had && navigate && S.cur) { if (/\/\d+$/.test(location.hash)) location.hash = href.torrent(S.cur) }
}

const KEY_ACTIONS = {
  'close-theater': () => closeTheater(true),
  'close-modal': () => $('#modal').click(),
  'focus-open': () => { const q = $('#open-q'); if (q) q.focus(); else $('#btn-open').click() },
  toggle: () => { const v = tv?.video; if (v) v.paused ? v.play().catch(() => {}) : v.pause() },
  'seek-back': () => { const v = tv?.video; if (v) v.currentTime = Math.max(0, v.currentTime - SEEK_STEP) },
  'seek-forward': () => { const v = tv?.video; if (v && isFinite(v.duration)) v.currentTime = Math.min(v.duration, v.currentTime + SEEK_STEP) },
  fullscreen: () => { const v = tv?.video; if (!v) return; if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); else v.requestFullscreen?.().catch(() => {}) },
  next: () => step(1),
  prev: () => step(-1)
}
addEventListener('keydown', e => {
  const t = e.target
  const action = keyAction(e, {
    theater: !theater.hidden,
    modal: !$('#modal').hidden,
    typing: isTypingTarget(t),
    onControl: !!t?.closest?.('button, a[href], video, summary, details')
  })
  if (!action) return
  e.preventDefault()
  KEY_ACTIONS[action]()
})

/* ---- audio dock ---- */
const audio = new Audio()
audio.preload = 'auto'
audio.crossOrigin = 'anonymous'
const dock = $('#dock')
let dk = null

async function playAudio (t, idx) {
  const hash = t.infoHash
  const e = lib.get(hash)
  const f = t.files[idx]
  S.play = { hash, idx }
  if (!tv && !theater.hidden) closeTheater(false)
  audio.src = f.streamURL
  const start = S.start.get(key(hash, idx)) ?? e?.pos?.[idx]?.[0] ?? 0
  S.start.delete(key(hash, idx))
  audio.onloadedmetadata = () => {
    const rec = lib.get(hash)?.files?.[idx]
    if (rec && !rec.m.dur) { rec.m.dur = Math.round(audio.duration); lib.upsert(hash, { files: lib.get(hash).files }) }
    if (start > 10 && start < audio.duration - 15) audio.currentTime = start
    audio.onloadedmetadata = null
  }
  audio.play().catch(() => {})
  renderDock()
  // tags are at the front of the file we are already streaming: read them now
  const rec = e?.files?.[idx]
  if (rec && !rec.m.tagged) { await applyTags(t, idx); lib.upsert(hash, { files: e.files }); if (S.play?.idx === idx) renderDock(); updateRow(hash, idx) }
}

function renderDock () {
  if (!S.play) { dock.hidden = true; document.body.classList.remove('has-dock'); return }
  const { hash, idx } = S.play
  const e = lib.get(hash); const f = e.files[idx]; const m = f.m
  const { list, at } = siblings(hash, idx)
  const cover = f.th || e.th
  dk = {
    play: ib('play', 'Play', () => (audio.paused ? audio.play() : audio.pause()), { cls: 'go' }),
    seek: h('input', { type: 'range', min: 0, max: 1000, value: 0, 'aria-label': 'Seek', oninput: ev => { if (audio.duration) audio.currentTime = ev.target.value / 1000 * audio.duration } }),
    cur: h('time', {}, '0:00'), dur: h('time', {}, m.dur ? fmtTime(m.dur) : '–:––')
  }
  dock.replaceChildren(
    h('div', { class: 'ficon audio', style: artStyle(cover, hash) }, !cover && icon('audio')),
    h('div', { class: 'info' }, h('div', { class: 'tt' }, m.title || f.p.split('/').pop()),
      h('div', { class: 'ar' }, [m.artist, m.album].filter(Boolean).join(' · ') || e.n),
      h('div', { class: 'seek' }, dk.cur, dk.seek, dk.dur)),
    h('div', { class: 'ctl' },
      ib('prev', 'Previous track', () => stepAudio(-1), { disabled: at <= 0 }), dk.play,
      ib('next', 'Next track', () => stepAudio(1), { disabled: at >= list.length - 1 }),
      ib('link', 'Share', () => openShare(hash, idx, audio.currentTime > 5 ? audio.currentTime : 0)),
      ib('download', 'Download', () => saveFile(hash, idx)),
      ib('close', 'Stop', stopAudio)))
  dock.hidden = false
  document.body.classList.add('has-dock')
  syncPlayIcon()
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: m.title || '', artist: m.artist || '', album: m.album || e.n || '', artwork: cover ? [{ src: cover }] : [] })
    navigator.mediaSession.setActionHandler('previoustrack', () => stepAudio(-1))
    navigator.mediaSession.setActionHandler('nexttrack', () => stepAudio(1))
  }
}
function syncPlayIcon () {
  if (!dk) return
  const label = audio.paused ? 'Play' : 'Pause'
  dk.play.replaceChildren(icon(audio.paused ? 'play' : 'pause'))
  dk.play.setAttribute('aria-label', label); dk.play.title = label
}
function stepAudio (d) {
  if (!S.play) return
  const { list, at } = siblings(S.play.hash, S.play.idx)
  const n = list[at + d]; if (n) openFile(S.play.hash, n.i)
}
function stopAudio () { audio.pause(); audio.removeAttribute('src'); audio.load(); S.play = null; renderDock(); updateLive() }
audio.addEventListener('play', syncPlayIcon)
audio.addEventListener('pause', syncPlayIcon)
audio.addEventListener('ended', () => { if (S.play) { lib.setProgress(S.play.hash, S.play.idx, audio.duration, audio.duration); stepAudio(1) } })
audio.addEventListener('error', () => { if (S.play) toast('This browser cannot play that audio format. Download it instead.', 'bad') })
let audioSaved = 0
audio.addEventListener('timeupdate', () => {
  if (!dk || !S.play) return
  dk.cur.textContent = fmtTime(audio.currentTime)
  if (audio.duration) { dk.dur.textContent = fmtTime(audio.duration); dk.seek.value = audio.currentTime / audio.duration * 1000; dk.seek.style.setProperty('--p', (audio.currentTime / audio.duration * 100) + '%') }
  if (Date.now() - audioSaved > 5000) { audioSaved = Date.now(); lib.setProgress(S.play.hash, S.play.idx, audio.currentTime, audio.duration) }
})

/* --------------------------------------------------------------- downloading */

async function saveFile (hash, idx, dirHandle) {
  const t = await connect(hash).catch(() => null)
  if (!t) return toast('Could not connect to download.', 'bad')
  await whenReady(t)
  const f = t.files[idx]
  const k = key(hash, idx)
  if (S.dl.has(k)) { S.dl.get(k).abort.abort(); return }
  if (!fsa && !dirHandle) {
    // No File System Access API (Firefox/Safari): hand the stream URL to the browser's download manager.
    const a = h('a', { href: f.downloadURL || f.streamURL, download: f.name }); document.body.append(a); a.click(); a.remove()
    toast('Download started.')
    return
  }
  try {
    let handle
    if (dirHandle) {
      const segs = f.path.split('/'); let d = dirHandle
      for (const s of segs.slice(0, -1)) d = await d.getDirectoryHandle(s, { create: true })
      handle = await d.getFileHandle(segs.at(-1), { create: true })
    } else handle = await window.showSaveFilePicker({ suggestedName: f.name })
    const w = await handle.createWritable()
    const st = { written: 0, total: f.length, abort: new AbortController() }
    S.dl.set(k, st)
    toast(`Saving ${f.name}… (press download again to cancel)`)
    const counter = new TransformStream({ transform (c, ctl) { st.written += c.length; ctl.enqueue(c) } })
    await f.stream().pipeThrough(counter).pipeTo(w, { signal: st.abort.signal })
    toast(`Saved ${f.name}`)
  } catch (err) {
    if (err.name === 'AbortError' && !S.dl.has(k)) return // picker dismissed
    toast(err.name === 'AbortError' ? 'Download cancelled.' : 'Save failed: ' + (err.message || err), err.name === 'AbortError' ? '' : 'bad')
  } finally { S.dl.delete(k) }
}

async function saveAll (hash) {
  let dir
  try { dir = await window.showDirectoryPicker({ mode: 'readwrite' }) } catch { return }
  const e = lib.get(hash)
  toast(`Saving ${e.files.length} files…`)
  for (let i = 0; i < e.files.length; i++) await saveFile(hash, i, dir)
  toast('All files saved.')
}

/* -------------------------------------------------------------------- share */

async function openShare (hash, idx, time = 0) {
  const e = lib.get(hash) || {}
  const state = { play: idx != null || (e.files || []).some(f => f.m.kind === 'video' || f.m.kind === 'audio'), time: time > 0 }
  const url = h('input', { class: 'url', readonly: true, onfocus: ev => ev.target.select() })
  const info = h('span', {})
  const refresh = async () => {
    const link = await makeShareUrl({ hash, name: e.n || '', trackers: e.tr || [], file: idx, play: state.play, time: state.time ? time : 0 })
    url.value = link; info.textContent = `${link.length} characters`
  }
  const opt = (label, hint, prop, disabled) => h('label', { class: 'opt' },
    h('input', { type: 'checkbox', checked: state[prop], disabled, onchange: ev => { state[prop] = ev.target.checked; refresh() } }), label, ' ', h('small', {}, hint))
  const close = modal(
    h('h3', {}, 'Share'), h('p', {}, idx != null ? (e.files?.[idx]?.m.label || 'This file') : (e.n || 'This torrent')),
    url,
    opt('Play on open', '', 'play'),
    time > 0 && opt('Start at ' + fmtTime(time), '', 'time'),
    h('div', { class: 'foot' }, info, h('div', { class: 'ract' },
      h('button', { class: 'btn sec sm', type: 'button', onclick: () => { navigator.clipboard.writeText(buildMagnet({ hash, name: e.n, trackers: e.tr })); toast('Magnet link copied') } }, 'Copy magnet'),
      h('button', { class: 'btn sm', type: 'button', onclick: async () => { await navigator.clipboard.writeText(url.value); toast('Link copied'); close() } }, 'Copy link'))))
  await refresh()
  url.focus(); url.select()
}

/* ---------------------------------------------------------------- open input */

$('#btn-open').addEventListener('click', () => {
  const input = h('input', { class: 'url', placeholder: 'magnet:?xt=urn:btih:…', 'aria-label': 'Magnet link or info-hash', style: { fontFamily: 'inherit', fontSize: '15px' } })
  const go = () => { const v = input.value; close(); if (v.trim()) openInput(v) }
  const close = modal(h('h3', {}, 'Open'), h('p', {}, 'Magnet link, info-hash or .torrent file.'), input,
    h('div', { class: 'foot' }, h('button', { class: 'btn sec sm', type: 'button', onclick: () => { close(); chooseFile() } }, 'choose file'), h('button', { class: 'btn sm', type: 'button', onclick: go }, 'open')))
  // preventDefault: closing the dialog hands focus back to the button that opened it, and the
  // browser would deliver this Enter's keypress there and open the dialog again
  input.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); go() } })
  input.focus()
})
$('#file-input').addEventListener('change', ev => { const f = ev.target.files[0]; ev.target.value = ''; if (f) openTorrentFile(f) })

addEventListener('paste', ev => {
  if (/input|textarea/i.test(ev.target.tagName)) return
  const text = ev.clipboardData?.getData('text') || ''
  if (/^magnet:/i.test(text.trim())) { ev.preventDefault(); openInput(text) }
})
let dragDepth = 0
addEventListener('dragenter', ev => { ev.preventDefault(); dragDepth++; $('#drop').hidden = false })
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop').hidden = true } })
addEventListener('dragover', ev => ev.preventDefault())
addEventListener('drop', ev => {
  ev.preventDefault(); dragDepth = 0; $('#drop').hidden = true
  const file = [...(ev.dataTransfer?.files || [])].find(f => /\.torrent$/i.test(f.name))
  if (file) return openTorrentFile(file)
  const text = ev.dataTransfer?.getData('text/plain') || ev.dataTransfer?.getData('text/uri-list') || ''
  if (text) openInput(text)
})

/* --------------------------------------------------------------------- boot */

addEventListener('hashchange', route)
$('#skip').addEventListener('click', ev => { ev.preventDefault(); view.focus() })
navigator.storage?.getDirectory?.().then(async r => { for await (const [n] of r.entries()) if (n.startsWith('fx-')) r.removeEntry(n).catch(() => {}) }).catch(() => {})
await lib.load()
await engine.init() // bridge probe works on plain http too (e.g. a phone on the LAN); only in-page WebTorrent needs a secure context
renderMode()
if (!engine.supported() && !location.hash.startsWith('#b=')) {
  renderTabs(parseRoute(''))
  view.replaceChildren(h('p', { class: 'notice' }, 'In-browser streaming needs a secure context (https or localhost). Otherwise start mote-bridge and open its pairing link.'))
} else {
  await route()
}
// expose for debugging
window.__mote = { S, lib, engine, tv: () => tv }
