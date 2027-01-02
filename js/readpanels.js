// The two sheets of the reader: **type** and **contents**. Drawing only; what they hold and say is decided in readset.js and
// reader.js. Every press changes the thing in place.
import { h } from './ui.js'
import { SIZES, LETTERS, PAPERS, SETTINGS_TEXT } from './readset.js'

const press = (label, on, run, k, more = {}) => h('button', { type: 'button', 'aria-pressed': String(on), data: { k }, onclick: run, ...more }, label)
const row = (name, control) => h('div', { class: 'trow' }, h('span', { class: 'tname' }, name), control)
const choice = (name, list, now, choose) => row(name, h('div', { class: 'seg', role: 'group', 'aria-label': name },
  ...list.map(([value, label]) => press(label, value === now, () => choose(value), `${name}-${label}`))))

/**
 * set: the choices; px: the size on the screen; even: readset.js evenRule(); two: the window has room for two columns.
 * lay: is the book's own layout on; fonts: does it bring letters. change(key, value), layOut(on), reset(). -> the elements of the panel.
 */
export function typePanel ({ set, px, even, two, lay, fonts, change, layOut, reset }) {
  const at = SIZES.indexOf(px)
  const small = (label, by, k) => {
    const to = at + by
    const b = h('button', { type: 'button', class: 'a ' + k, 'aria-label': label, disabled: to < 0 || to >= SIZES.length || null, data: { k: 'size-' + k }, onclick: () => change('size', to) }, 'A')
    return b
  }
  const size = h('div', { class: 'steps', role: 'group', 'aria-label': 'size' },
    small('smaller', -1, 'less'),
    h('div', { class: 'dots' }, ...SIZES.map((n, i) => press(h('i', {}), i === at, () => change('size', i), 'size-' + i, { 'aria-label': `${n} px` }))),
    small('larger', 1, 'more'))
  const letters = h('div', { class: 'seg', role: 'group', 'aria-label': 'letters' },
    ...Object.keys(LETTERS).filter(k => k !== 'own' || fonts).map(k => { const b = press(k === 'own' ? SETTINGS_TEXT.own : k, k === set.letters, () => change('letters', k), 'letters-' + k); b.style.fontFamily = LETTERS[k].face; return b }))
  const papers = h('div', { class: 'sws', role: 'group', 'aria-label': 'paper' },
    ...['paper', 'sepia', 'dark', 'black'].map(k => {
      const b = press(k, k === set.paper, () => change('paper', k), 'paper-' + k)
      b.style.background = PAPERS[k].bg; b.style.color = PAPERS[k].text
      return b
    }))
  const toggle = (label, on, run, k, disabled = null) => h('button', { type: 'button', class: 'tgl', role: 'switch', 'aria-checked': String(on), 'aria-label': label, disabled, data: { k }, onclick: run }, h('i', {}))
  const own = row(SETTINGS_TEXT.layout, toggle(SETTINGS_TEXT.layout, lay, () => layOut(!lay), 'layout'))
  own.setAttribute('class', 'trow long')
  return [
    row('size', size),
    row('letters', letters),
    row('paper', papers),
    choice('lines', [['close', 'close'], ['normal', 'normal'], ['open', 'open']], set.lines, v => change('lines', v)),
    choice('margins', [['narrow', 'narrow'], ['normal', 'normal'], ['wide', 'wide']], set.margins, v => change('margins', v)),
    two && set.turn !== 'long' && choice('columns', [['one', 'one'], ['two', 'two']], set.cols, v => change('cols', v)),
    choice('turning', [['pages', 'pages'], ['long', 'one long page']], set.turn, v => change('turn', v)),
    row('even edges', toggle('even edges', even.on, () => change('even', !even.on), 'even', !even.can || null)),
    even.why && h('p', { class: 'small rwhy' }, even.why),
    own,
    h('p', { class: 'small' }, SETTINGS_TEXT.kept + ' ', h('button', { type: 'button', class: 'rlk', data: { k: 'motes' }, onclick: reset }, SETTINGS_TEXT.motes))
  ].filter(Boolean)
}

/** The words above the lists of a book. tabs: names; now: the open one; choose(name). */
export const tabRow = (tabs, now, choose) => h('div', { class: 'rtabs', role: 'group', 'aria-label': 'lists' },
  ...tabs.map(name => h('button', { type: 'button', 'aria-pressed': String(name === now), data: { k: 'tab-' + name }, onclick: () => choose(name) }, name)))

/** rows: readset.js contentsRows(), or { title, depth } while the book is not counted. go(index). */
export function contentsPanel (rows, go) {
  if (!rows.length) return [h('p', { class: 'small' }, 'This book has no list of chapters.')]
  return [h('ul', { class: 'rl' }, ...rows.map((r, i) => {
    const b = h('button', { type: 'button', class: r.here ? 'now' : '', 'aria-current': r.here ? 'true' : null, data: { k: 'toc-' + i }, onclick: () => go(i) },
      h('span', {}, r.title), r.note && h('small', {}, r.note))
    b.style.paddingLeft = Math.min(r.depth, 4) * 16 + 'px'
    return h('li', {}, b)
  }))]
}
