// Draws netsearch.js: the "from networks" section of the search, and the page of one album or song found there. Every name is
// a stranger's and goes in as text, with its own direction. h makes an element (ui.js), so this is tested without a page.
import { FIND_TEXT as T, MEANINGS } from './netsearch.js'
import { plural } from './format.js'
import { secondClick, GATE_TEXT } from './gate.js'
import { wayLine } from './netlink-view.js'
import { PERSON_TEXT } from './netperson.js'

/**
 * Where the focus goes after a redraw. keys: the data-k there are now; at: the one that had it. A button's key names the copy it
 * acts on, so when that copy is no longer what stands there, the focus goes to nothing that fetches or picks. null: the section.
 */
export function refocus (keys, at) {
  if (keys.includes(at)) return at
  const row = /^(n\d+):(?:play|keep|from|read):/.exec(at)?.[1]
  const to = row || (/^(?:npage|nuse|nfrom|nread):/.test(at) ? 'nback' : null)
  return keys.includes(to) ? to : null
}

/** on: { glyph() and hold(ev) for netlink-view.js wayLine(); mark?(net) -> an element or null: where a find came from, stop(), search() again, choose(), more(what), fetch(copy, mode), use(id, key), person({ net, at, name }), read(who) and readIcon(sent) -> the drawing (netperson.js), href(id), back(), settings, about, off(id) } */
export function netViews (h, on) {
  const button = (k, label, run, cls = 'btn sm sec', name = null) => h('button', { class: cls, type: 'button', data: { k }, 'aria-label': name, onclick: run }, label)
  // key: the row or page; no: the copy's number; the artist tells two songs of one title apart
  const playKeep = (k, { copy, copyId: no, title, artist }) => {
    const named = [title, artist].filter(Boolean).join(', ')
    return [
      button(`${k}:play:${no}`, T.play, () => on.fetch(copy, 'warm'), 'btn sm', `${T.play}: ${named}`),
      button(`${k}:keep:${no}`, T.keep, () => on.fetch(copy, 'keep'), 'btn sm sec', `${T.keep}: ${named}`)
    ]
  }
  // a person's name, pressed for their whole list; a remote is refused it, as every press of a link's card
  const name = (k, person) => h('button', { class: 'link nperson', type: 'button', dir: 'auto', data: { k, pad: 'no' }, 'aria-label': T.listOf(person.name), onclick: ev => { if (!secondClick(ev)) on.person(person) } }, person.name)
  // the small icon beside a person: what they wrote. Another one when they wrote to the owner
  const read = (k, who) => who && h('button', { class: 'nread' + (who.wrote ? ' sent' : ''), type: 'button', data: { k, pad: 'no' }, title: (who.wrote ? PERSON_TEXT.wrote : PERSON_TEXT.open)(who.name), 'aria-label': (who.wrote ? PERSON_TEXT.wrote : PERSON_TEXT.open)(who.name), onclick: ev => { if (!secondClick(ev)) on.read(who) } }, on.readIcon(who.wrote))
  // a person as they stand in a line: the name, pressed where their list can be opened, and the icon
  const who = (k, c, id) => [c.person ? name(k, c.person) : h('bdi', {}, c.name), read(id, c.read)]
  // the words about the copy, and after whose it is the mark of its network: in the line, so it is no third button beside them
  const lineOf = c => {
    const mark = on.mark?.(c.copy.net)
    if (!mark && !c.person && !c.read) return h('div', { class: 'rs', dir: 'auto' }, [c.line, c.others].filter(Boolean).join(' · '))
    const words = c.person || c.read ? [c.lead && c.lead + ' · ', 'from ', ...who(`n${c.id}:from:${c.copyId}`, c, `n${c.id}:read:${c.copyId}`), c.tail && ' · ' + c.tail] : [c.line]
    return h('div', { class: 'rs nline', dir: 'auto' }, ...words, mark && c.line && ' · ', mark, c.others && ' · ' + c.others)
  }
  const row = c => h('div', { class: 'row nrow' },
    h('div', { class: 'ficon audio', 'aria-hidden': 'true' }),
    h('div', { class: 'rmain' },
      h('a', { class: 'rt', dir: 'auto', href: on.href(c.id), data: { k: `n${c.id}` } }, c.title),
      c.sub && h('div', { class: 'rs', dir: 'auto' }, c.sub),
      lineOf(c)),
    h('div', { class: 'ract' }, playKeep(`n${c.id}`, c)))
  const words = () => h('details', { class: 'nwords' }, h('summary', { data: { k: 'nwords' } }, T.words),
    h('dl', {}, MEANINGS.map(([word, text]) => [h('dt', {}, word), h('dd', {}, text)])))
  const state = l => h('p', { class: 'quietline nstate', dir: 'auto' }, l.word && h('b', {}, l.word + ' '), l.text,
    l.link && [' ', h('a', { class: 'link', href: on.settings, data: { k: 'nset:' + l.id } }, T.settings)],
    l.choose && [' ', h('button', { class: 'link', type: 'button', data: { k: 'nchoose', pad: 'no' }, onclick: ev => { if (!secondClick(ev)) on.choose() } }, GATE_TEXT.chooseHow)])

  /** The children of the section, for netsearch.model(). */
  function section (m, band = null) {
    const list = (what, rows, more) => rows.length > 0 && [
      h('h3', { class: 'nsub' }, T[what]),
      h('div', { class: 'list' }, rows.map(row)),
      more > 0 && h('p', { class: 'quietline' }, button('nmore:' + what, `${T.more} (${more})`, () => on.more(what), 'link'))
    ]
    // two keys, and the second click of a double press does nothing: else it would stop what the first began
    const once = run => ev => { if (!secondClick(ev)) run() }
    // the search goes out by itself: what stands here is only how to end it, or to ask once more
    const act = m.listening ? button('nstop', T.stop, once(on.stop)) : m.can && m.searched && button('ngo', T.again, once(on.search))
    return [
      h('div', { class: 'sec-h' }, h('h2', {}, T.head), h('span', { class: 'n', role: band ? null : 'status' }, m.head), h('span', { class: 'more' }, act)),
      m.about && h('p', { class: 'quietline', dir: 'auto' }, m.about, ' · ', h('a', { class: 'link', href: on.about, target: '_blank', rel: 'noopener', data: { k: 'nabout', pad: 'no' } }, T.about)),
      m.told && h('p', { class: 'quietline', dir: 'auto' }, m.told.text, ' ', button('noff', T.off, once(() => on.off(m.told.id)), 'link')),
      wayLine(h, m.told?.way, on),
      band, // the picture of the search: before what is said and found, so that nothing below it moves it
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
      p.copy && on.mark?.(p.copy.net) && h('p', { class: 'small srcline' }, on.mark(p.copy.net)),
      h('p', { dir: 'auto' }, p.picked),
      h('p', { class: 'small', dir: 'auto' }, p.facts),
      h('p', { class: 'nacts' }, playKeep('npage', p)),
      h('p', { class: 'small' }, T.plays),
      h('ol', { class: 'list nsongs' }, p.songs.map(s => h('li', {}, h('span', { class: 'num' }, String(s.no)), h('span', { dir: 'auto' }, s.title), h('span', { class: 'small' }, s.time)))),
      h('h3', { class: 'nsub' }, plural(p.copies.length + p.more, 'copy', 'copies')),
      h('div', { class: 'list' }, p.copies.map(c => h('div', { class: 'row nrow ncopy' },
        h('div', { class: 'rmain' }, h('div', { class: 'rt', dir: 'auto' }, c.person || c.read ? [...who('nfrom:' + c.id, c, 'nread:' + c.id), c.tail && ' · ' + c.tail].filter(Boolean) : c.who), h('div', { class: 'rs' }, c.line)),
        h('div', { class: 'ract' }, c.picked ? h('span', { class: 'small' }, T.picked) : button('nuse:' + c.id, T.use, () => on.use(p.id, c.key), 'btn sm sec', `${T.use}: ${c.who}`))))),
      p.more > 0 && h('p', { class: 'quietline' }, button('nmore:copies', `${T.more} (${p.more})`, () => on.more('copies'), 'link')),
      h('p', { class: 'quietline' }, T.rule),
      words()
    ].filter(Boolean)
  }
  return { section, page }
}
