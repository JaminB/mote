// Draws netlink.js: the card of a network's own link, inside a dialog. Every name is a stranger's and goes in as text, with its
// own direction. h makes an element (ui.js), so this is tested without a page.
import { LINK_TEXT as T } from './netlink.js'
import { secondClick, GATE_TEXT } from './gate.js'

/** The line of gate.js othersSee(), with the header's own drawing. on: { glyph() -> that drawing, or null; hold(ev) }. pad: a remote is refused the press. */
export function wayLine (h, way, on) {
  return way && h('p', { class: 'wayline gmark', data: { icon: way.icon } }, way.icon && on.glyph?.(), h('span', {}, way.text,
    way.hold && [' ', h('button', { class: 'link', type: 'button', data: { k: 'way-hold', pad: 'no' }, onclick: ev => { if (!secondClick(ev)) on.hold(ev) } }, GATE_TEXT.holdTo)]))
}

/**
 * on: { act(id), into(folder), back(), more(), pick(file, on), look(words), glyph(), hold(ev) }. words: what stands in the field now, kept over a redraw.
 * The card's presses are the owner's own, so a remote is refused them (pad: 'no'); it may put the card away.
 */
export function netCardView (h, on) {
  const once = run => ev => { if (!secondClick(ev)) run() }
  return (m, words = null) => {
    const button = (k, label, run, cls, data = { k, pad: 'no' }) => h('button', { class: cls, type: 'button', data, onclick: once(run) }, label)
    const field = m.elsewhere != null && h('input', { class: 'url plain', 'aria-label': T.words, dir: 'auto', value: words ?? m.elsewhere, data: { k: 'nl-words' } })
    return [
      h('h3', { dir: 'auto' }, m.title),
      m.lines.map((t, i) => h('p', { class: i ? 'small' : '', dir: 'auto' }, t)),
      m.busy && h('p', { class: 'quietline', role: 'status' }, m.busy),
      m.problem && h('p', { class: 'notice', role: 'alert', dir: 'auto' }, m.problem),
      m.up && h('p', { class: 'quietline' }, button('nl-up', T.up, () => on.back(), 'link')),
      m.folders.length > 0 && h('ul', { class: 'netfiles' }, m.folders.map((d, i) => h('li', {}, h('button', { class: 'link', type: 'button', dir: 'auto', data: { k: 'nl-d' + i, pad: 'no' }, onclick: once(() => on.into(d.folder)) }, d.name)))),
      m.files?.length > 0 && h('ul', { class: 'netfiles', tabindex: '0', 'aria-label': 'files' }, m.files.map((f, i) => h('li', { class: f.linked ? 'linked' : null },
        h('label', { class: 'opt', dir: 'auto' }, h('input', { type: 'checkbox', checked: f.picked || null, data: { k: 'nl-f' + i, pad: 'no' }, onchange: ev => on.pick(f.file, ev.target.checked) }), h('span', { dir: 'auto' }, f.name), f.linked && h('span', { class: 'chip' }, T.linked)),
        h('span', { class: 'small' }, f.size)))),
      m.more && h('p', { class: 'quietline' }, button('nl-more', T.more, () => on.more(), 'link')),
      field && h('p', { class: 'nl-look' }, field, button('nl-look', T.elsewhere, () => on.look(field.value), 'btn sm sec')),
      wayLine(h, m.way, on),
      h('div', { class: 'foot wraps' }, button('nl-cancel', m.acts[0].label, () => on.act('cancel'), 'btn sm sec', { k: 'nl-cancel' }),
        h('span', { class: 'acts' }, m.acts.slice(1).map(a => h('button', { class: 'btn sm' + (a.main ? '' : ' sec'), type: 'button', data: { k: 'nl-' + a.id, pad: 'no', act: a.id }, onclick: once(() => on.act(a.id)) }, a.label))))
    ].flat(Infinity).filter(Boolean)
  }
}
