'use strict'
// Subtitles for the video that is playing. The manifest's "player" action puts a button on the player;
// Mote then draws exports.view in a panel over the video and sends its presses to exports.event.
// Mote stops a plugin whose call takes 10 seconds, so searches run detached, and a download is waited for
// only as long as the press that asked for it lasts; both refresh the panel when they finish.

const { deriveTerms, applyForm, normTitle } = require('./lib/terms.js')
const { toTag } = require('./lib/lang.js')
const { searchAll, byId, explain } = require('./lib/providers.js')
const { buildPanelView } = require('./lib/panel.js')
const { remember, recall, forget } = require('./lib/remember.js')
const { makeQueue } = require('./lib/queue.js')

const MAX_SHIFT = 600
const PRESS_MS = 4000 // a press is good for 5 seconds
const MAX_TEXTS = 3 // downloads kept for another press

const queue = makeQueue(2) // Mote allows a plugin 2 requests at once

let st = null // the state of the video the panel was last opened on
let opening = 0 // the newest open(); an older one finishing later must not replace its state
let generation = 0 // a search that is no longer the newest drops its results

// Read again the next time the panel is drawn. The subtitles on the video are not affected.
mote.on('settings', () => { st = null; opening++; generation++ })

const isFor = (s, arg) => !!s && s.h === arg.h && s.i === arg.i
const reason = err => String((err && err.message) || err).slice(0, 200)
const refresh = () => mote.ui.refresh().catch(() => {})

/** The state for the video a call is about, opened when it is not the one at hand. */
async function stateFor (arg) {
  if (!isFor(st, arg)) {
    const mine = ++opening
    const settings = await mote.settings.get().catch(() => null) || {}
    const saved = await recall(mote.storage, arg.h, arg.i).catch(() => null)
    if (!isFor(st, arg)) {
      const s = newState(arg, settings, saved)
      if (mine !== opening) return s // the panel is on another video by now, or a newer call is opening this one
      st = s
      if (s.terms.extra) s.message = 'This looks like an extra, not the film or episode itself. Press search to look anyway.'
      else if (s.terms.title || s.terms.imdb) search(s)
    }
  }
  sync(st, arg)
  return st
}

function newState (arg, settings, saved) {
  return {
    h: arg.h,
    i: arg.i,
    terms: deriveTerms(arg.media),
    lang: toTag(settings.language) || 'en',
    hearing: settings.hearing || 'avoid',
    editing: false,
    searching: false,
    searched: false,
    rows: [],
    candidates: [],
    errors: [],
    message: '',
    active: null,
    saved,
    downloading: '',
    moving: null, // the offset asked for and not yet answered: a quick second press adds to it
    press: 0, // the newest press that decides what is on the video
    texts: new Map()
  }
}

/**
 * Mote says what is on the video, and is right where this state is not: our track goes when the video is
 * closed, and stays when the plugin is started again. text is null for a track this run did not put there.
 */
function sync (s, arg) {
  if (!arg.showing) s.active = null
  else if (!s.active) s.active = { key: '', label: String(arg.showing.label || 'subtitles'), offset: Number(arg.showing.offset) || 0, lang: '', text: null }
}

function search (s) {
  const gen = ++generation
  Object.assign(s, { editing: false, searching: true, searched: false, rows: [], candidates: [], errors: [] })
  run(s, gen).catch(() => {})
}

async function run (s, gen) {
  const current = () => gen === generation && s === st
  const ctx = {
    fetch: req => queue.run(() => {
      if (!current()) throw new Error('a newer search replaced this one')
      return mote.net.fetch(req)
    })
  }
  let found
  try { found = await searchAll(s.terms, s.lang, ctx) } catch (err) { found = { rows: [], candidates: [], errors: [reason(err)] } }
  if (!current()) return
  Object.assign(s, found, { searching: false, searched: true })
  await refresh()
}

exports.view = async function view (arg) {
  return buildPanelView(await stateFor(arg))
}

/** Put a track on the video, or say in the panel why not. */
async function show (s, sub) {
  try {
    await mote.player.subtitles.set({ h: s.h, i: s.i, text: sub.text, label: sub.label.slice(0, 60), lang: sub.lang, offset: sub.offset })
  } catch (err) {
    const code = err && err.code
    if (code === 'activation') s.message = 'The subtitles are ready. Press the button once more to show them.'
    else if (code === 'not-found') s.message = 'The video changed. Open this panel again.'
    else s.message = 'These subtitles could not be shown: ' + reason(err)
    return
  }
  s.active = sub
  s.moving = null
  await keep(s)
}

/** Remembering is a convenience: the subtitles are on screen whether or not it works. */
async function keep (s) {
  if (s.active.text == null) return
  s.saved = s.active
  await remember(mote.storage, s.h, s.i, s.active).catch(() => {})
}

async function download (s, row) {
  const provider = byId(row.provider)
  try {
    const text = await provider.download(row, { fetch: req => queue.run(() => mote.net.fetch(req), true) })
    s.texts.set(row.key, text)
    if (s.texts.size > MAX_TEXTS) s.texts.delete(s.texts.keys().next().value)
    return { text }
  } catch (err) { return { error: explain(provider, err) } }
}

async function use (s, key) {
  const row = s.rows.find(r => r.key === key)
  if (!row) return
  const press = ++s.press
  const latest = () => press === s.press
  s.downloading = ''
  let got = s.texts.has(key) ? { text: s.texts.get(key) } : null
  if (!got) {
    s.downloading = key
    refresh() // shows "downloading..." while this call waits
    const job = download(s, row)
    let timer
    got = await Promise.race([job, new Promise(resolve => { timer = setTimeout(resolve, PRESS_MS, null) })])
    clearTimeout(timer)
    if (!got) { // slow: this call ends now, and the user is told when the file is here
      job.then(late => {
        if (!latest()) return
        s.downloading = ''
        s.message = late.error || 'The subtitles are ready. Press the button once more to show them.'
        return refresh()
      })
      return
    }
  }
  if (!latest()) return // another choice was made while this one was on its way
  s.downloading = ''
  if (got.error) s.message = got.error
  else await show(s, { key, label: row.name, lang: row.lang, offset: 0, text: got.text })
}

async function shift (s, by) {
  if (!s.active || !Number.isFinite(by)) return
  const track = s.active.key
  const offset = Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, Math.round(((s.moving ?? s.active.offset) + by) * 10) / 10))
  s.moving = offset
  try { await mote.player.subtitles.offset(offset) } catch (err) {
    s.message = 'The timing could not be changed: ' + reason(err)
    return
  } finally { if (s.moving === offset) s.moving = null }
  if (!s.active || s.active.key !== track) return // other subtitles by now
  s.active = { ...s.active, offset }
  await keep(s)
}

function pick (s, id) {
  const c = s.candidates.find(x => x.id === id)
  if (!c) return
  const alone = s.candidates.filter(x => normTitle(x.name) === normTitle(c.name)).length === 1
  s.asked = s.terms
  s.terms = { ...s.terms, title: c.name || s.terms.title, imdb: id, chosen: 'picked', sure: alone }
  search(s)
}

exports.event = async function event (arg) {
  const s = await stateFor(arg)
  s.message = ''
  switch (arg.event) {
    case 'find':
      s.terms = applyForm(s.terms, arg.values)
      s.lang = toTag(arg.values && arg.values.lang) || s.lang
      if (s.terms.title || s.terms.imdb) search(s)
      else s.message = 'Enter a title or an IMDb id.'
      break
    case 'edit': s.editing = true; break
    case 'pick': pick(s, arg.value); break
    case 'unpick': // back to the question
      if (s.terms.chosen !== 'picked') return
      s.terms = s.asked
      search(s)
      break
    case 'use': await use(s, arg.value); break
    case 'again':
      s.press++
      if (s.saved) await show(s, s.saved)
      break
    case 'shift': await shift(s, arg.value); break
    case 'off':
      s.press++
      s.downloading = ''
      await mote.player.subtitles.clear().catch(() => {})
      s.active = null
      break
    case 'forget':
      await forget(mote.storage, s.h, s.i).catch(() => {})
      s.saved = null
      break
  }
}
