'use strict'
// The panel over the video, as Mote's view tree. Pure: main.js holds the state.

const { LANGUAGES, langName } = require('./lang.js')
const { rankRows } = require('./rank.js')
const { shownTitle } = require('./terms.js')

const MAX_ROWS = 40
const SOURCES = { stremio: 'OpenSubtitles', gestdown: 'Gestdown' }
const cut = (v, n) => String(v == null ? '' : v).slice(0, n)
const button = (label, event, value, more) => ({ type: 'button', label, small: true, action: value === undefined ? { event } : { event, value }, ...more })

function offsetText (s) {
  if (!s) return 'in time with the file'
  return `${Math.abs(s).toFixed(1)} s ${s > 0 ? 'later' : 'earlier'}`
}

function current (st) {
  return [
    { type: 'heading', level: 2, text: 'showing now' },
    { type: 'text', text: `${cut(st.active.label, 200)} (${offsetText(st.active.offset)})` },
    {
      type: 'row',
      children: [
        button('0.5 s earlier', 'shift', -0.5, { style: 'secondary' }),
        button('0.1 s earlier', 'shift', -0.1, { style: 'secondary' }),
        button('0.1 s later', 'shift', 0.1, { style: 'secondary' }),
        button('0.5 s later', 'shift', 0.5, { style: 'secondary' }),
        button('turn off', 'off', undefined, { style: 'secondary' })
      ]
    }
  ]
}

function form (st) {
  const t = st.terms
  const num = v => v == null ? '' : String(v)
  return {
    type: 'form',
    submit: { label: 'search', action: 'find' },
    children: [
      { type: 'input', name: 'title', label: 'title or IMDb id', kind: 'search', value: cut(shownTitle(t), 200) },
      { type: 'input', name: 'year', label: 'year', kind: 'number', value: num(t.year) },
      { type: 'input', name: 'season', label: 'season (shows)', kind: 'number', value: num(t.season) },
      { type: 'input', name: 'episode', label: 'episode (shows)', kind: 'number', value: num(t.episode) },
      { type: 'select', name: 'lang', label: 'language', value: st.lang, options: LANGUAGES.map(l => ({ value: l.tag, label: l.name })) }
    ]
  }
}

/** One line instead of the form, so the results come first and no answer replaces a form being filled in. */
function searchedFor (st) {
  const t = st.terms
  const what = [shownTitle(t), t.kind === 'episode' ? `S${t.season} E${t.episode}` : t.year, langName(st.lang)].filter(Boolean).join(' · ')
  const kids = [{ type: 'text', tone: 'dim', text: cut(what, 300) }, button('change search', 'edit', undefined, { style: 'secondary' })]
  if (t.chosen === 'picked') kids.push(button('other titles', 'unpick', undefined, { style: 'secondary' }))
  return { type: 'row', children: kids }
}

function rowItem (st, r) {
  const meta = [SOURCES[r.provider]]
  if (r.hi) meta.push('hearing impaired')
  if (r.forced) meta.push('forced')
  if (r.maybe) meta.push('may be ' + langName(r.maybe))
  const on = !!st.active && st.active.key === r.key
  const wait = st.downloading === r.key
  return {
    type: 'item',
    icon: 'text',
    title: cut(r.name, 200),
    meta,
    current: on,
    actions: [button(on ? 'showing' : wait ? 'downloading...' : 'use', 'use', r.key, on || wait ? { disabled: true } : {})]
  }
}

/** state: { terms, lang, hearing, editing, downloading, searching, searched, rows, candidates, errors, message, active, saved } */
function buildPanelView (st) {
  const kids = []
  if (st.message) kids.push({ type: 'notice', text: cut(st.message, 400) })
  if (st.active) kids.push(...current(st))
  else if (st.saved) {
    kids.push({
      type: 'list',
      title: 'used last time',
      children: [{ type: 'item', icon: 'text', title: cut(st.saved.label, 200), meta: [offsetText(st.saved.offset)], actions: [button('use again', 'again'), button('forget', 'forget', undefined, { style: 'secondary' })] }]
    })
  }
  const shown = rankRows(st.rows, { lang: st.lang, file: st.terms.file, hearing: st.hearing })
  kids.push(!st.editing && (st.searching || shown.length) ? searchedFor(st) : form(st))
  if (!st.editing && !st.searching && !shown.length && st.terms.chosen === 'picked') kids.push(button('other titles', 'unpick', undefined, { style: 'secondary' }))
  for (const e of st.errors) kids.push({ type: 'notice', text: cut(e, 400) })
  if (st.searching) kids.push({ type: 'notice', text: 'Searching for subtitles...' })
  if (shown.length) {
    const n = Math.min(shown.length, MAX_ROWS)
    kids.push({
      type: 'list',
      title: `${langName(st.lang)}: ${shown.length > n ? `best ${n} of ${shown.length}` : `${n} found`}`,
      children: shown.slice(0, MAX_ROWS).map(r => rowItem(st, r))
    })
  } else if (st.candidates.length) {
    kids.push({
      type: 'list',
      title: 'which one is it?',
      children: st.candidates.map(c => ({ type: 'item', icon: 'video', title: cut(c.name, 200) || c.id, meta: [c.year ? String(c.year) : 'year unknown', c.id], actions: [button('this one', 'pick', c.id)] }))
    })
    kids.push({ type: 'text', tone: 'dim', size: 'small', text: 'Not listed? Enter its IMDb id (tt and digits) as the title.' })
  } else if (st.searched && !st.searching) {
    const others = [...new Set(st.rows.map(r => r.lang))].map(langName).sort()
    if (others.length) kids.push({ type: 'empty', text: `Nothing in ${langName(st.lang)}. Found in: ${others.join(', ')}.` })
    else if (!st.errors.length) kids.push({ type: 'empty', text: 'No subtitles found. Check the title, or enter the IMDb id.' })
  }
  return { type: 'stack', children: kids }
}

module.exports = { buildPanelView, offsetText, MAX_ROWS }
