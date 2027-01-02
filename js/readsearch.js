// The reader's sheet **search** and what it remembers while the book is open: the words, the hits, the one that was chosen.
// Nothing of it is stored. The finding is bookfind.js; going to a place is the reader's.
import { h } from './ui.js'
import { FIND_TEXT, findNotes } from './bookfind.js'

const WAIT = 250 // ms after the last letter before it is looked for

/**
 * env: finder() -> a promise of bookfind.js createFinder, once the book is counted; notes() -> the rows of the reader's
 * marks; place(hit) -> the count of a hit in the book; chapter(c) -> its name; go(hit); timers.
 * -> { panel(), ask(text), hits(item), step(by), on(), clear(), stop() }
 */
export function createSearch (env) {
  const timers = env.timers ?? globalThis
  let query = ''
  let found = null // { hits, more, notes }
  let state = '' // 'reading' | 'searching' | ''
  let chosen = null // a hit of the book
  let live = false // the hits are marked on the page
  let turn = 0
  let timer = null
  let list = null // the elements of the open sheet
  let count = null

  async function run () {
    timers.clearTimeout(timer); timer = null
    const mine = ++turn
    const q = query.trim()
    chosen = null; live = false
    if (!q) { found = null; state = ''; draw(); return }
    state = 'searching'; draw()
    const finder = await env.finder(() => { if (mine === turn && state !== 'reading') { state = 'reading'; draw() } })
    if (mine !== turn || !finder) return
    const got = await finder.find(q, { stale: () => mine !== turn, reading: () => { if (state !== 'reading') { state = 'reading'; draw() } } })
    if (!got) return
    const notes = await findNotes(env.notes(), q)
    if (mine !== turn) return
    found = { ...got, notes, q }
    state = ''
    draw()
  }

  function row (hit, i) {
    const c = env.place(hit)
    const b = h('button', { type: 'button', class: hit === chosen ? 'now' : '', 'aria-current': hit === chosen ? 'true' : null, data: { k: 'hit-' + i }, onclick: () => pick(hit) },
      h('span', {}, hit.note && h('small', {}, FIND_TEXT.note + ' '), hit.before, h('mark', {}, hit.word), hit.after))
    return { c, li: h('li', {}, b) }
  }
  function rows (hits, i0) {
    const out = []
    let last = null
    hits.forEach((hit, i) => {
      const { c, li } = row(hit, i0 + i)
      const name = env.chapter(c)
      if (name && name !== last) { out.push(h('li', { class: 'rsch' }, name)); last = name }
      out.push(li)
    })
    return out
  }
  function draw () {
    if (!list) return
    let said = ''
    const kids = []
    if (state) said = state === 'reading' ? FIND_TEXT.reading : FIND_TEXT.searching
    else if (found) {
      const total = found.hits.length + found.notes.length
      said = total ? FIND_TEXT.count(total, found.more) : FIND_TEXT.nothing(found.q)
      const whole = found.hits.filter(x => x.whole)
      const part = found.hits.filter(x => !x.whole)
      // the reader's notes stand among the whole words, where their place is
      const first = [...whole, ...found.notes].sort((a, b) => env.place(a) - env.place(b))
      kids.push(...rows(first, 0))
      if (part.length) kids.push(...(first.length ? [h('li', { class: 'rsch part' }, FIND_TEXT.part)] : []), ...rows(part, first.length))
      if (found.more) kids.push(h('li', { class: 'rsmore' }, FIND_TEXT.more))
    }
    count.replaceChildren(said)
    list.replaceChildren(...kids)
  }

  /** A press on a hit: every hit is marked, this one outlined. A note is only a place. */
  function pick (hit) {
    if (!hit.note) { chosen = hit; live = true } else live = false
    env.go(hit)
  }
  const inOrder = () => [...(found?.hits ?? [])].sort((a, b) => env.place(a) - env.place(b))

  return {
    /** The sheet's insides; the field is first, and is given the focus by the reader. */
    panel () {
      const field = h('input', { type: 'search', class: 'rfield', value: query, maxlength: '200', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search', 'aria-label': FIND_TEXT.field, data: { k: 'find' } })
      count = h('p', { class: 'small rscount', role: 'status' })
      list = h('ul', { class: 'rl rsl2' })
      field.addEventListener('input', () => {
        query = field.value
        turn++
        timers.clearTimeout(timer)
        timer = timers.setTimeout(run, WAIT)
      })
      field.addEventListener('keydown', ev => {
        const first = ev.key === 'ArrowDown' && list.querySelector('button') // a TV's remote has no Tab
        if (first) { ev.preventDefault(); ev.stopPropagation(); first.focus() } else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); env.shut() } else if (ev.key === 'Enter') {
          ev.preventDefault(); ev.stopPropagation()
          if (timer || !found || found.q !== query.trim()) { run(); return }
          const all = inOrder()
          if (all.length) pick(ev.shiftKey ? all.at(-1) : all.find(x => env.place(x) >= env.here()) ?? all[0])
        }
      })
      draw()
      return [field, count, list]
    },
    /** Looks for these words, as if they were typed; the sheet is opened after it. */
    ask (text) { query = text; run() },
    /** What is marked in an item of the book: [[from, to]] in the chapter's counts, and which of them is the chosen one. */
    marked (item) {
      const hits = live ? found.hits.filter(x => x.item === item) : []
      return { ranges: hits.map(x => [x.at, x.to]), chosen: hits.indexOf(chosen) }
    },
    /** The hit after (1) or before (-1) the chosen one, in the order of the book. */
    step (by) {
      if (!live) return false
      const all = inOrder()
      pick(all[(all.indexOf(chosen) + by + all.length) % all.length])
      return true
    },
    on: () => live,
    clear () { live = false; chosen = null },
    stop () { turn++; timers.clearTimeout(timer); timer = null; list = null }
  }
}
