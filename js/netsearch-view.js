// Draws netsearch.js: the "from networks" section of the search, and the page of one album or song found there. Every name is
// a stranger's and goes in as text, with its own direction. h makes an element (ui.js), so this is tested without a page.
import { FIND_TEXT as T, MEANINGS } from './netsearch.js'
import { plural } from './format.js'

/** on: { search(), stop(), more(what), fetch(copy, mode), use(id, key), href(id), back(), settings } */
export function netViews (h, on) {
  const button = (k, label, run, cls = 'btn sm sec', name = null) => h('button', { class: cls, type: 'button', data: { k }, 'aria-label': name, onclick: run }, label)
  const playKeep = (k, copy, title) => [
    button(`${k}:play`, T.play, () => on.fetch(copy, 'warm'), 'btn sm', `${T.play}: ${title}`),
    button(`${k}:keep`, T.keep, () => on.fetch(copy, 'keep'), 'btn sm sec', `${T.keep}: ${title}`)
  ]
  const row = c => h('div', { class: 'row nrow' },
    h('div', { class: 'ficon audio', 'aria-hidden': 'true' }),
    h('div', { class: 'rmain' },
      h('a', { class: 'rt', dir: 'auto', href: on.href(c.id), data: { k: `n${c.id}` } }, c.title),
      c.sub && h('div', { class: 'rs', dir: 'auto' }, c.sub),
      h('div', { class: 'rs', dir: 'auto' }, [c.line, c.others].filter(Boolean).join(' · '))),
    h('div', { class: 'ract' }, playKeep(`n${c.id}`, c.copy, c.title)))
  const words = () => h('details', { class: 'nwords' }, h('summary', { data: { k: 'nwords' } }, T.words),
    h('dl', {}, MEANINGS.map(([word, text]) => [h('dt', {}, word), h('dd', {}, text)])))
  const state = l => h('p', { class: 'quietline nstate', dir: 'auto' }, l.word && h('b', {}, l.word + ' '), l.text,
    l.link && [' ', h('a', { class: 'link', href: on.settings, data: { k: 'nset:' + l.id } }, T.settings)])

  /** The children of the section, for netsearch.model(). */
  function section (m) {
    const list = (what, rows, more) => rows.length > 0 && [
      h('h3', { class: 'nsub' }, T[what]),
      h('div', { class: 'list' }, rows.map(row)),
      more > 0 && h('p', { class: 'quietline' }, button('nmore:' + what, `${T.more} (${more})`, () => on.more(what), 'link'))
    ]
    const act = m.listening ? button('ngo', T.stop, on.stop) : m.can && button('ngo', m.searched ? T.again : T.search, on.search)
    return [
      h('div', { class: 'sec-h' }, h('h2', {}, T.head), h('span', { class: 'n', role: 'status' }, m.head), h('span', { class: 'more' }, act)),
      m.lines.map(state),
      list('albums', m.albums, m.moreAlbums),
      list('songs', m.songs, m.moreSongs),
      m.foot && [h('p', { class: 'quietline' }, m.foot), words()]
    ].flat(Infinity).filter(Boolean)
  }

  /** The page of one find, for netsearch.page(); p null: it is gone. */
  function page (p) {
    const back = h('p', { class: 'quietline' }, button('nback', T.back, on.back, 'link'))
    if (!p) return [back, h('p', { class: 'empty' }, T.gone)]
    return [
      back,
      h('h2', { class: 'ntitle', dir: 'auto' }, p.title),
      p.sub && h('p', { class: 'small', dir: 'auto' }, p.sub),
      h('p', { dir: 'auto' }, p.picked),
      h('p', { class: 'small', dir: 'auto' }, p.facts),
      h('p', { class: 'nacts' }, playKeep('npage', p.copy, p.title)),
      h('p', { class: 'small' }, T.plays),
      h('ol', { class: 'list nsongs' }, p.songs.map(s => h('li', {}, h('span', { class: 'num' }, String(s.no)), h('span', { dir: 'auto' }, s.title), h('span', { class: 'small' }, s.time)))),
      h('h3', { class: 'nsub' }, plural(p.copies.length + p.more, 'copy', 'copies')),
      h('div', { class: 'list' }, p.copies.map((c, i) => h('div', { class: 'row nrow ncopy' },
        h('div', { class: 'rmain' }, h('div', { class: 'rt', dir: 'auto' }, c.who), h('div', { class: 'rs' }, c.line)),
        h('div', { class: 'ract' }, c.picked ? h('span', { class: 'small' }, T.picked) : button('nuse:' + i, T.use, () => on.use(p.id, c.key), 'btn sm sec', `${T.use}: ${c.who}`))))),
      p.more > 0 && h('p', { class: 'quietline' }, button('nmore:copies', `${T.more} (${p.more})`, () => on.more('copies'), 'link')),
      h('p', { class: 'quietline' }, T.rule),
      words()
    ].filter(Boolean)
  }
  return { section, page }
}
