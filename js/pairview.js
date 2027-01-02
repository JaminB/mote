// The question whether a book and a recording go together, and **check**, the list of what Mote paired: drawn the same in the
// reader's card and in a dialog of the page. button(label, run, { go, link, k }) is the button of the place it stands in.
import { h } from './ui.js'
import { PAIR_TEXT, askRows, checkRows, placeRows, textName } from './pairwords.js'
import { changeHand, readHand } from './bookpair.js'

const FIRST = 8 // rows before "more"
let named = 0 // one group of answers is not another's

/** info: { title, kind, sound }. done(answer); shut(). */
export function askKids ({ p, info, button, done, shut }) {
  let chosen = p.answer || 1
  const name = 'pair-' + (++named)
  return [h('div', { class: 'pq' },
    h('p', {}, PAIR_TEXT.why),
    h('dl', {}, ...askRows(p, info).map(([dt, line, small]) => h('div', {}, h('dt', {}, dt), h('dd', {}, line, h('small', {}, small))))),
    h('div', { class: 'pans', role: 'radiogroup', 'aria-label': PAIR_TEXT.ask }, ...PAIR_TEXT.answers.map(a =>
      h('label', {}, h('input', { type: 'radio', name, value: String(a.id), checked: a.id === chosen || null, onchange: () => { chosen = a.id } }), h('span', {}, a.label, h('small', {}, a.small)))))),
  h('div', { class: 'pfoot' }, h('small', {}, PAIR_TEXT.change), button('not now', shut, { link: true, k: 'not' }), button('go on', () => done(chosen), { go: true, k: 'go' }))]
}

/**
 * look() -> the pairing as it stands now. hand(text): keeps the changes made by hand, '' for none. apart(): keeps the two
 * apart; forget([id]) -> a promise: places shown go; shut(). The list draws itself anew after a change.
 */
export function checkKids ({ look, hand, apart, forget, button, shut }) {
  const box = h('div', { class: 'pcheck' })
  const said = h('p', { class: 'small', role: 'status' })
  let all = false
  let open = null // the row that is being changed
  let every = false // all shown places are listed
  const sound = (A, j) => A[j].title || 'Part ' + (j + 1)
  function draw (focus = null) {
    const p = look()
    if (!p) return
    const { T, A } = p.book
    const text = p.book.by === 'hand' ? p.hand : ''
    const rows = p.reason === 'one-piece' || !p.pairs?.length ? [] : checkRows(p)
    const places = placeRows(p); const listed = every ? places : places.slice(0, FIRST)
    const drop = async (ids, n) => { const ok = await forget(ids); said.replaceChildren(ok ? PAIR_TEXT.saved : PAIR_TEXT.unkept); draw(look() && placeRows(look()).length ? 'forget:' + Math.max(0, n - 1) : 'shut') }
    const change = to => {
      const next = changeHand(p.book, text, to)
      const at = open
      open = null
      if (next == null) said.replaceChildren(PAIR_TEXT.full); else { said.replaceChildren(PAIR_TEXT.saved); hand(next) }
      draw(at)
    }
    const pick = (r, n) => {
      const byText = r.i != null
      const list = byText ? A.map((_, j) => sound(A, j)) : T.map(textName)
      const now = byText ? r.j : r.i
      return h('select', { 'aria-label': byText ? 'what ' + r.left + ' goes with' : 'what ' + r.right + ' goes with', data: { k: 'pick:' + n }, onchange: ev => { const to = ev.target.value === '' ? null : +ev.target.value; change(byText ? { i: r.i, j: to } : { i: to, j: r.j }) } },
        h('option', { value: '', selected: now == null || null }, byText ? PAIR_TEXT.nothing : PAIR_TEXT.notThere), ...list.map((x, k) => h('option', { value: String(k), selected: k === now || null }, x)))
    }
    const shown = all ? rows : rows.slice(0, FIRST)
    box.replaceChildren(...[
      rows.length > 0 && h('div', { class: 'pairrows', role: 'list' }, ...shown.map((r, n) => {
        const fixed = r.i == null && r.j == null
        const byText = r.i != null
        const cell = (side, words) => open === n && (side === 'r') === byText ? h('span', {}, pick(r, n)) : h('span', { class: words === PAIR_TEXT.nothing || words === PAIR_TEXT.notThere ? 'pno' : '' }, words)
        return h('div', { class: 'pairrow', role: 'listitem' }, cell('l', r.left), h('span', { class: 'peq', 'aria-label': r.is ? 'goes with' : '' }, r.is || '\u00b7'), cell('r', r.right),
          fixed || open === n ? h('span', {}) : button('change', () => { open = n; draw('pick:' + n) }, { link: true, k: 'change:' + n }))
      })),
      h('div', { class: 'pairacts' },
        rows.length > shown.length && button(rows.length - shown.length + ' more', () => { all = true; draw('change:' + FIRST) }, { link: true, k: 'more' }),
        readHand(text).length > 0 && button(PAIR_TEXT.back, () => { open = null; hand(''); said.replaceChildren(PAIR_TEXT.saved); draw('shut') }, { link: true, k: 'undo' }),
        rows.length > 0 && button(PAIR_TEXT.apart, apart, { link: true, k: 'apart' })),
      places.length > 0 && h('h3', { class: 'pplaces' }, PAIR_TEXT.shown),
      places.length > 0 && h('div', { class: 'pairrows', role: 'list', 'aria-label': PAIR_TEXT.shown }, ...listed.map((r, n) =>
        h('div', { class: 'pairrow', role: 'listitem' }, h('span', {}, r.left, r.out && h('small', {}, r.out)), h('span', { class: 'peq', 'aria-label': 'goes with' }, r.out ? '\u00b7' : '='), h('span', {}, r.right), button(PAIR_TEXT.forget, () => drop([r.id], n), { link: true, k: 'forget:' + n })))),
      places.length > listed.length && button(places.length - listed.length + ' more', () => { every = true; draw('forget:' + FIRST) }, { link: true, k: 'places' })
    ].filter(Boolean))
    if (focus != null) ([...box.querySelectorAll('button, select')].find(b => b.getAttribute('data-k') === (typeof focus === 'number' ? 'change:' + focus : focus)) ?? close).focus()
  }
  const close = button('close', shut, { go: true, k: 'shut' })
  draw()
  return [box, h('div', { class: 'pfoot' }, said, close)]
}
