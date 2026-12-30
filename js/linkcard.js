// A magnet that says what, not where (codec.js, "a link to content on a network"): the card Mote shows for one, which hashes are
// held back until the owner has pressed something, and the link made of a song or an album. Nothing is asked of any network here.
import { marked, fromHex, contentName } from './codec.js'
import { QUALITY_WORDS, qualityOf } from './copies.js'
import { NETSET_TEXT } from './netsettings.js'
import { NET_TEXT } from './netitem.js'
import { secondClick } from './gate.js'

export const CARD_TEXT = {
  head: 'a link to content',
  kinds: { music: ['a song', 'an album'], film: ['a film', 'films'], book: ['a book', 'books'] },
  lost: 'This link has lost its title, so there is nothing to look for.',
  willLook: 'Mote will look for: ',
  searches: names => `This searches ${names} under your name there. Whoever made this link can watch for these words, and so learn your name there, and your address if the file comes from them.`,
  networks: 'the networks',
  cannot: { film: 'Mote cannot look for films on networks yet.', book: 'Mote cannot look for books on networks yet.' },
  noBridge: 'This needs the bridge.',
  getBridge: 'the bridge',
  noPlugin: 'This comes from other people. Mote needs a plugin that knows a network for it.',
  findOne: 'find one',
  signedOut: name => `One thing is missing: you are not signed in to ${name}.`,
  signIn: 'sign in',
  connecting: name => `Signing in to ${name}…`,
  noMusic: 'None of your networks has music.',
  look: 'look for it',
  torrent: 'open as a torrent',
  not: 'Not what you expected? ',
  unsure: 'Mote cannot be sure before the file is here: you pick.',
  like: 'looks like it',
  held: 'This is a link to content. Open it to see what it is.',
  copyTitle: 'Copy link',
  says: 'The link says: ',
  copied: 'Link copied',
  fromName: ' (from the file’s name)',
  noLink: { film: 'A film has no link of this kind yet.', book: 'A book has no link of this kind yet.', words: 'There are no words to put in the link.' }
}
const T = CARD_TEXT

const seen = new Map()
/** Does this info-hash (40 hex) carry the mark? Remembered: it is asked of every tile. */
export function markedHash (hash) {
  if (!/^[0-9a-f]{40}$/i.test(hash || '')) return false
  let is = seen.get(hash)
  if (is === undefined) {
    if (seen.size > 20000) seen.clear()
    seen.set(hash, is = !!marked(fromHex(hash)))
  }
  return is
}

/** The words of a content link as a search: without the ending of a file, and without the dash between. */
export function searchWords ({ name = '', several = false }) {
  return (several ? name : name.replace(/\.[a-z0-9]{1,5}$/i, '')).replace(/(^| )-(?= |$)/g, '$1').replace(/ +/g, ' ').trim()
}

/**
 * What the card shows. content: from sourceOfMagnet. bridge: is one connected. who: netsearch.who(). stopped: the gate's words.
 * looked: "look for it" was pressed. -> { title, what, lines: [{ text, link?: 'bridge'|'plugins'|'networks', label? }], press, off, both, lost }
 * press: the button "look for it" stands there; off: it does nothing now. It keeps its place, so that nothing slides under a second click.
 */
export function cardModel (content, { bridge = false, who = null, stopped = '', looked = false } = {}) {
  const lost = content.as === 'untitled'
  const kind = T.kinds[content.kind][content.several ? 1 : 0]
  // the word alone says little here for "good"
  const quality = content.quality === 2 ? 'good quality' : content.quality ? QUALITY_WORDS[['low', 'good', 'high', 'full'][content.quality - 1]] : ''
  const out = { title: content.name || T.head, what: [content.name ? kind : '', quality].filter(Boolean).join(' · '), lines: [], press: content.as === 'both' && content.kind === 'music', off: true, both: content.as === 'both', lost }
  const say = (text, link, label) => out.lines.push({ text, ...(link && { link, label }) })
  if (lost) { say(T.lost); return out }
  say(T.willLook + searchWords(content))
  if (content.kind !== 'music') { say(T.cannot[content.kind]); return out }
  if (!bridge) { say(T.noBridge, 'bridge', T.getBridge); return out }
  if (!who?.declared) { say(T.noPlugin, 'plugins', T.findOne); return out }
  if (who.nets === null) { say(who.silent ? NETSET_TEXT.silent : NETSET_TEXT.asking); return out }
  const music = who.nets.filter(n => n.kinds.includes('music'))
  if (!music.length) { say(T.noMusic, 'plugins', T.findOne); return out }
  const ready = music.filter(n => n.state === 'ready')
  say(T.searches(ready.map(n => n.name).join(' and ') || T.networks))
  if (ready.length || looked) { out.press = true; out.off = looked || !ready.length }
  if (ready.length) return out
  const [n] = music
  if (n.state === 'connecting') say(T.connecting(n.name))
  else if (n.state === 'stopped') say(stopped, 'networks', T.signIn)
  else say(T.signedOut(n.name), 'networks', T.signIn)
  return out
}

/** Draws cardModel(). h: ui.js's. on: { look(), torrent(), href(link) } */
export function cardView (h, m, on) {
  // the second click of a double press does nothing: else "open as a torrent" would be pressed by it
  const button = (k, label, run, cls, off = false) => h('button', { class: cls, type: 'button', data: { k }, 'aria-disabled': off ? 'true' : null, onclick: ev => { if (!off && !secondClick(ev)) run() } }, label)
  return [
    h('h2', { class: 'ntitle', dir: 'auto' }, m.title),
    m.what && h('p', { class: 'small' }, m.what),
    m.lines.map(l => h('p', { class: 'small', dir: 'auto' }, l.text, l.link && [' ', h('a', { class: 'link', href: on.href(l.link), data: { k: 'lk:' + l.link } }, l.label)])),
    (m.press || m.both || m.lost) && h('p', { class: 'nacts' },
      m.press && button('lk:look', T.look, on.look, 'btn sm', m.off),
      (m.both || m.lost) && button('lk:torrent', T.torrent, on.torrent, 'btn sm sec')),
    !m.both && !m.lost && h('p', { class: 'quietline' }, T.not, button('lk:torrent', T.torrent, on.torrent, 'link'))
  ].flat(Infinity).filter(Boolean)
}

const extOf = path => /\.([a-z0-9]{1,5})$/i.exec(path || '')?.[1].toLowerCase() || ''
const QUALITY_CODE = { low: 1, good: 2, high: 3, full: 4 }
const same = list => new Set(list).size === 1 ? list[0] : ''
// What stands in brackets at the end of a name is often a note of whoever named the file, a nickname among them.
const bare = text => {
  let s = String(text || '').trim()
  for (let was = ''; was !== s;) { was = s; s = s.replace(/\s*(\[[^[\]]*\]|\([^()]*\)|\{[^{}]*\}|【[^【】]*】)$/, '').trim() }
  return s
}

/**
 * What contentMagnet() needs for a song (idx) or an album (idx null) of a library item that came from a network, or null: only
 * sound that is no audiobook has such a link. The bridge gives no sum yet, so the link stands on the words and the size.
 */
export function shareContent (entry, idx = null) {
  if (!entry?.files || entry.cls?.kind === 'audiobook') return null
  const sound = f => f?.m?.kind === 'audio' && !f.m.sample
  const all = idx == null ? entry.files : [entry.files[idx]]
  const files = all.filter(sound)
  if (!files.length) return null
  // a word the file's own tags say, or the owner typed, goes as it is; one read from a name loses its brackets and is said so
  let fromName = false
  const word = (f, key) => {
    const said = f.x?.[key] ?? (key === 'artist' ? f.x?.albumArtist : null) ?? entry.ov?.[entry.files.indexOf(f)]?.[key]
    if (said) return f.m[key] || ''
    const read = bare(f.m[key])
    fromName ||= !!read
    return read
  }
  const named = text => { fromName = true; return bare(text) }
  const code = f => QUALITY_CODE[qualityOf(extOf(f.p), null)] || 0
  const quality = Math.min(...files.map(code))
  const size = files.reduce((n, f) => n + f.l, 0)
  let out
  if (files.length === 1) {
    const [f] = files
    out = { kind: 'music', quality, size, artist: word(f, 'artist'), title: word(f, 'title') || named(f.p.split('/').pop().replace(/\.[a-z0-9]{1,5}$/i, '')), ext: extOf(f.p) }
  } else {
    out = { kind: 'music', several: true, quality, size, artist: same(files.map(f => word(f, 'artist'))), title: same(files.map(f => word(f, 'album'))) || named(entry.n) }
  }
  return fromName ? { ...out, fromName } : out
}
/** Why there is no link to copy, when shareContent() gave nothing to make one of. */
export function whyNoLink (entry, idx = null) {
  const all = (idx == null ? entry?.files : [entry?.files?.[idx]])?.filter(Boolean) || []
  if (entry?.cls?.kind === 'audiobook' || all.some(f => f.m?.kind === 'book')) return T.noLink.book
  if (all.some(f => f.m?.kind === 'audio' && !f.m.sample)) return T.noLink.words
  return all.some(f => f.m?.kind === 'video') ? T.noLink.film : NET_TEXT.share
}
/** The words that link will carry, to be shown before it is copied. */
export const shareWords = c => contentName(c)
