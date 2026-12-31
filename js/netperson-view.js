// Draws netperson.js, inside a dialog. What a stranger wrote goes in as text, each piece with its own direction: no link is made
// of it and nothing is loaded for it. h makes an element (ui.js), so this is tested without a page.
import { PERSON_TEXT as T } from './netperson.js'
import { secondClick } from './gate.js'

/** on: { again(), hide(), close() } */
export function netPersonView (h, on) {
  const once = run => ev => { if (!secondClick(ev)) run() }
  const button = (k, label, run, cls) => h('button', { class: cls, type: 'button', data: { k, pad: 'no' }, onclick: once(run) }, label)
  const words = (text, cut, label) => [
    h('p', { class: 'nsaid', dir: 'auto', tabindex: '0', 'aria-label': label }, text),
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
        m.messages.map(x => [x.when && h('p', { class: 'small' }, x.when), words(x.text, x.cut, T.sent)])
      ],
      a && [
        h('h4', {}, T.about),
        a.busy && h('p', { class: 'quietline', role: 'status' }, T.asking),
        a.problem && h('p', { class: 'quietline', role: 'status' }, a.problem, ' ', button('npe-again', T.again, on.again, 'link')),
        !a.busy && !a.problem && (a.text ? words(a.text, a.cut, T.about) : h('p', { class: 'quietline' }, T.nothing))
      ],
      !m.hidden && h('p', { class: 'small' }, T.answer),
      h('div', { class: 'foot wraps' }, button('npe-close', T.close, on.close, 'btn sm sec'),
        !m.hidden && button('npe-hide', T.hide, on.hide, 'link'))
    ].flat(Infinity).filter(Boolean)
  }
}
