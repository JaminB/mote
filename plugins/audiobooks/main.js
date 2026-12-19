// Audiobooks for Mote: a media type (items it claims leave the music section) and a tab of its own.
// Uses only the plugin API (PLUGINS.md); its view is a tree of Mote's own components.
const { classify } = require('./lib/classify.js')
const books = require('./lib/books.js')
const librivox = require('./lib/librivox.js')

let find = { query: '', results: null, error: null } // the LibriVox search, kept while the plugin runs
// a speed chosen on a book's page before it plays (kept while the plugin runs; the API has no settings.set)
const chosen = new Map()
const speedOf = async h => {
  const state = await mote.player.state()
  if (state.playing && state.playing.h === h) return state.playing.rate
  return chosen.get(h) || +(await mote.settings.get()).rate || 1
}

exports.classify = async function ({ items }) {
  return items.map(item => {
    const r = classify(item)
    return r ? { h: item.h, kind: r.kind, data: r.data } : { h: item.h, kind: null }
  })
}

const nav = current => ({
  type: 'tabs',
  items: [
    { label: 'shelf', action: { route: '' }, current: current === 'shelf' },
    { label: 'find on librivox', action: { route: 'find' }, current: current === 'find' }
  ]
})

exports.view = async function ({ path }) {
  const parts = path ? path.split('/') : []
  if (parts[0] === 'book' && /^[0-9a-f]{40}$/.test(parts[1] || '')) return bookView(parts[1])
  if (parts[0] === 'find') return findView()
  if (parts[0] === 'page' && /^\d{1,4}$/.test(parts[1] || '')) return shelfView(+parts[1])
  return shelfView(0)
}

// One screen of the shelf holds PAGE books: the host refuses a screen of more than 2000 components, and
// each book's progress is one call (it stops a plugin that makes more than 120 in a burst). Every book
// is on some page; earlier/later move between them.
const PAGE = 60

async function shelfView (page) {
  const settings = await mote.settings.get()
  const list = (await mote.library.annotated()).filter(b => b.annotation && b.annotation.kind === 'audiobook')
  if (!list.length) {
    return { type: 'stack', children: [nav('shelf'), { type: 'heading', level: 1, text: 'audiobooks' }, { type: 'empty', text: 'No audiobooks in the library yet. Items with .m4b files, chapter folders or LibriVox recordings show up here.' }] }
  }
  // newest first; this page's books only, each with its progress (read from its file list)
  list.sort((a, b) => (b.opened || b.added) - (a.opened || a.added))
  const pages = Math.ceil(list.length / PAGE)
  page = Math.min(page, pages - 1)
  const detailed = []
  for (const b of list.slice(page * PAGE, (page + 1) * PAGE)) {
    let p = null
    try { p = books.progress(books.chapters(await mote.library.get(b.h, { files: true }))) } catch { /* removed meanwhile */ }
    detailed.push(Object.assign({}, b, { progress: p }))
  }
  const going = detailed.filter(b => b.progress && b.progress.started && b.progress.done < 0.97)
  const tile = b => ({
    type: 'tile',
    square: true,
    title: b.annotation.title || b.name || 'untitled',
    subtitle: [b.annotation.author, b.annotation.series && b.annotation.number != null ? b.annotation.series + ' ' + b.annotation.number : null].filter(Boolean).join(' · ') || undefined,
    image: 'thumb:' + b.h,
    progress: b.progress && b.progress.started ? b.progress.done : undefined,
    action: { route: 'book/' + b.h }
  })
  const out = [nav('shelf'), { type: 'heading', level: 1, text: 'audiobooks', count: list.length }]
  if (going.length && page === 0) out.push({ type: 'shelf', title: 'continue', square: true, children: going.slice(0, 12).map(tile) })
  for (const s of books.shelves(detailed, settings.group)) out.push({ type: 'shelf', title: s.title, count: s.books.length, square: true, children: s.books.map(tile) })
  if (pages > 1) {
    const move = []
    if (page > 0) move.push({ type: 'button', label: 'earlier', action: { route: page === 1 ? '' : 'page/' + (page - 1) } })
    move.push({ type: 'text', text: `page ${page + 1} of ${pages}`, tone: 'dim' })
    if (page < pages - 1) move.push({ type: 'button', label: 'later', action: { route: 'page/' + (page + 1) } })
    out.push({ type: 'row', children: move })
  }
  return { type: 'stack', children: out }
}

async function bookView (h) {
  let d
  try { d = await mote.library.get(h, { files: true }) } catch { return { type: 'stack', children: [{ type: 'back', label: 'audiobooks', action: { route: '' } }, { type: 'empty', text: 'This book is no longer in the library.' }] } }
  const a = d.annotation || {}
  const ch = books.chapters(d)
  const p = books.progress(ch)
  const state = await mote.player.state()
  const rate = await speedOf(h)
  const lines = [a.author, a.series ? a.series + (a.number != null ? ' · book ' + a.number : '') : null, ch.length + (ch.length === 1 ? ' file' : ' chapters')].filter(Boolean)
  const buttons = []
  if (ch.length) {
    const resume = ch[p.at]
    const label = p.finished ? 'listen again' : p.started ? 'resume · ' + (resume.title || 'chapter ' + (p.at + 1)) : 'start'
    buttons.push({ type: 'button', label, icon: 'play', action: { event: 'play', value: { i: resume.i, at: p.t } } })
  }
  return {
    type: 'stack',
    children: [
      { type: 'back', label: 'audiobooks', action: { route: '' } },
      { type: 'detail', title: a.title || d.name || 'untitled', lines, image: 'thumb:' + h, square: true, children: [{ type: 'row', children: buttons }] },
      p.started ? { type: 'meter', value: p.done, label: p.finished ? 'heard' : Math.round(p.done * 100) + '% heard' } : { type: 'text', text: 'Not started.', tone: 'dim' },
      // (opening it is the page's own action, not one this plugin asks for: words, not a button)
      !d.complete && { type: 'text', tone: 'dim', text: 'Not every chapter is known yet. Open it in the library to load its file list.' },
      { type: 'select', name: 'rate', label: 'speed', value: String(rate), action: 'rate', options: ['0.75', '1', '1.25', '1.5', '1.75', '2', '2.5'].map(v => ({ value: v, label: v + '×' })) },
      ch.length
        ? {
            type: 'list',
            title: 'chapters',
            children: ch.map((c, n) => ({
              type: 'item',
              number: String(n + 1),
              title: c.title || c.path.split('/').pop(),
              meta: [books.clock(c.dur), c.position && c.position.t > 0 ? 'at ' + books.clock(c.position.t) : null].filter(Boolean),
              current: !!(state.playing && state.playing.h === h && state.playing.i === c.i),
              progress: c.position && (c.position.d || c.dur) ? Math.min(1, c.position.t / (c.position.d || c.dur)) : undefined,
              action: { event: 'play', value: { i: c.i, at: c.position && c.position.d && c.position.t / c.position.d < 0.97 ? c.position.t : 0 } }
            }))
          }
        : { type: 'empty', text: 'No chapters yet: the file list has not been loaded.' }
    ].filter(Boolean)
  }
}

function findView () {
  const out = [nav('find'), { type: 'heading', level: 1, text: 'find on librivox' },
    { type: 'text', tone: 'dim', text: 'LibriVox recordings are public-domain books read by volunteers, archived on the Internet Archive.' },
    { type: 'form', submit: { label: 'search', action: 'find' }, children: [{ type: 'input', name: 'q', label: 'title or author', kind: 'search', value: find.query }] }]
  if (find.error) out.push({ type: 'notice', text: find.error })
  if (find.results && !find.results.length) out.push({ type: 'empty', text: 'Nothing found.' })
  if (find.results && find.results.length) {
    out.push({
      type: 'list',
      title: 'results',
      children: find.results.map(r => ({
        type: 'item',
        icon: 'audio',
        title: r.title,
        subtitle: r.author || undefined,
        actions: [{ type: 'button', label: 'add', small: true, action: { event: 'add', value: { magnet: r.magnet, name: r.title } } }]
      }))
    })
  }
  return { type: 'stack', children: out }
}

exports.event = async function ({ path, event, value, values }) {
  if (event === 'play') {
    const h = (path || '').split('/')[1]
    // a book keeps the speed it is playing at; one started here begins at the speed chosen on its page,
    // else the one in the settings
    return mote.player.play({ h, i: value.i, at: value.at || 0, rate: await speedOf(h) })
  }
  if (event === 'rate') {
    const r = +((values && values.rate) || value || 1)
    const h = (path || '').split('/')[1]
    if (/^[0-9a-f]{40}$/.test(h || '')) chosen.set(h, r)
    return mote.player.rate(r)
  }
  if (event === 'find') {
    const q = String((values && values.q) || '').trim()
    find = { query: q, results: null, error: null }
    if (!q) return
    try {
      const res = await mote.net.fetch({ url: librivox.searchUrl(q), as: 'json' })
      if (res.status !== 200) throw new Error('the Internet Archive answered ' + res.status)
      find.results = librivox.results(res.body)
    } catch (err) { find.error = 'Could not search: ' + err.message }
    return
  }
  if (event === 'add') {
    const r = await mote.library.add({ magnet: value.magnet, name: value.name })
    await mote.ui.toast(r && r.added ? 'added to the library' : 'already in the library')
  }
}
