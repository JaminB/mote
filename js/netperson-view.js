// Draws netperson.js, inside a dialog. What a stranger wrote goes in as text, each piece with its own direction: no link is made
// of it and nothing is loaded for it. h makes an element (ui.js), so this is tested without a page.
import { PERSON_TEXT as T } from './netperson.js'
import { secondClick } from './gate.js'

const once = run => ev => { if (!secondClick(ev)) run() }

/** The line in a network's row, and the names under it once pressed. m: createNetWriters().of(id); on: { toggle(), pick({ at, name }) } */
export function netWritersView (h, id, m, on) {
  return h('div', { class: 'uwrote' },
    h('p', {}, T.writers(m.from.length), ' ', h('button', { class: 'link', type: 'button', 'aria-expanded': String(m.open), data: { k: `net:${id}:wrote` }, onclick: once(on.toggle) }, T.read)),
    m.open && h('ul', {}, m.from.map(w => h('li', {}, h('button', { class: 'link', type: 'button', dir: 'auto', data: { k: `net:${id}:w:${w.at}` }, onclick: once(() => on.pick(w)) }, w.name)))))
}

/** on: { again(), hide(), close() } */
export function netPersonView (h, on) {
  const button = (k, label, run, cls) => h('button', { class: cls, type: 'button', data: { k, pad: 'no' }, onclick: once(run) }, label)
  // k: what has the keyboard keeps it when the sheet is drawn anew
  const words = (text, cut, label, k) => [
    h('p', { class: 'nsaid', dir: 'auto', tabindex: '0', 'aria-label': label, data: { k } }, text),
    cut && h('p', { class: 'small' }, T.more)
  ]
  return m => {
    const a = m.about
    return [
      h('h3', { dir: 'auto' }, m.name),
      m.hidden && h('p', { role: 'status' }, T.hidden),
      m.problem && h('p', { class: 'notice', role: 'alert' }, m.problem),
      // what came to you first: it is what would else go unnoticed
      m.messages.length > 0 && [
        h('h4', {}, T.sent),
        m.messages.map((x, i) => [x.when && h('p', { class: 'small' }, x.when), words(x.text, x.cut, T.sent, `npe-sent-${i}`)])
      ],
      a && [
        h('h4', {}, T.about),
        a.busy && h('p', { class: 'quietline', role: 'status' }, T.asking),
        a.problem && h('p', { class: 'quietline', role: 'status' }, a.problem, ' ', button('npe-again', T.again, on.again, 'link')),
        !a.busy && !a.problem && (a.text ? words(a.text, a.cut, T.about, 'npe-about') : h('p', { class: 'quietline' }, T.nothing))
      ],
      !m.hidden && h('p', { class: 'small' }, T.answer),
      h('div', { class: 'foot wraps' }, button('npe-close', T.close, on.close, 'btn sm sec'),
        !m.hidden && button('npe-hide', T.hide, on.hide, 'link'))
    ].flat(Infinity).filter(Boolean)
  }
}
