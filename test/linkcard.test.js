import { describe, it, expect, vi } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { El } from './fakedom.js'
import { CARD_TEXT as T, markedHash, searchWords, cardModel, cardView, shareContent, shareWords, whyNoLink } from '../js/linkcard.js'
import { NET_TEXT } from '../js/netitem.js'
import { contentMagnet, contentShort, sourceOfMagnet, decodeLink, parseMagnet } from '../js/codec.js'

const SONG = { kind: 'music', quality: 4, size: 30, artist: 'Nadia Quell', title: 'Low Tide', ext: 'flac' }
const MAGNET = contentMagnet(SONG)
const content = (over = {}) => ({ ...sourceOfMagnet(MAGNET).content, ...over })
const net = (state = 'ready', kinds = ['music'], name = 'Example') => ({ name, state, kinds })
const who = (...nets) => ({ declared: true, nets })
const texts = m => m.lines.map(l => l.text)

describe('markedHash', () => {
  it('knows a content link’s hash, and nothing that is no hash', () => {
    const { hash } = parseMagnet(MAGNET)
    expect([markedHash(hash), markedHash(hash), markedHash('0'.repeat(40)), markedHash('x'), markedHash(undefined)]).toEqual([true, true, false, false, false])
  })
})

describe('searchWords', () => {
  it('leaves out the ending of a file and the dash between', () => {
    expect(searchWords({ name: 'Nadia Quell - Low Tide.flac' })).toBe('Nadia Quell Low Tide')
    expect(searchWords({ name: 'Nadia Quell - Tales Vol.2', several: true })).toBe('Nadia Quell Tales Vol.2')
    expect(searchWords({ name: 'Ada - - Wren' })).toBe('Ada Wren')
    expect(searchWords({})).toBe('')
  })
})

describe('cardModel', () => {
  const full = () => ({ bridge: true, who: who(net()) })

  it('names the thing, the words, and who is told, and offers one press', () => {
    const m = cardModel(content(), full())
    expect(m).toMatchObject({ title: 'Nadia Quell - Low Tide.flac', what: 'a song · full quality', press: true, off: false, both: false, lost: false })
    expect(texts(m)).toEqual([T.willLook + 'Nadia Quell Low Tide', T.searches('Example')])
    // pressed, the button stays where it was and does nothing
    expect(cardModel(content(), { ...full(), looked: true })).toMatchObject({ press: true, off: true })
    expect(cardModel(content({ as: 'both' }), {})).toMatchObject({ press: true, off: true })
    expect(cardModel(content({ several: true, quality: 0 }), full()).what).toBe('an album')
    expect([1, 2, 3].map(quality => cardModel(content({ quality }), full()).what)).toEqual(['a song · low quality', 'a song · good quality', 'a song · high quality'])
    expect(texts(cardModel(content(), { bridge: true, who: who(net(), net('ready', ['music'], 'Shelf')) }))[1]).toContain('Example and Shelf')
  })
  it('says what is missing, with the way there', () => {
    const say = o => cardModel(content(), o).lines.at(-1)
    expect(say({})).toEqual({ text: T.noBridge, link: 'bridge', label: T.getBridge })
    expect(say({ bridge: true, who: { declared: false, nets: [] } })).toEqual({ text: T.noPlugin, link: 'plugins', label: T.findOne })
    expect(say({ bridge: true, who: { declared: true, nets: null } }).text).toMatch(/asking/i)
    expect(say({ bridge: true, who: { declared: true, nets: null, silent: true } }).link).toBeUndefined()
    expect(say({ bridge: true, who: who(net('ready', ['film'])) })).toEqual({ text: T.noMusic, link: 'plugins', label: T.findOne })
    expect(say({ bridge: true, who: who(net('signed-out')) })).toEqual({ text: T.signedOut('Example'), link: 'networks', label: T.signIn })
    expect(say({ bridge: true, who: who(net('connecting')) }).text).toBe(T.connecting('Example'))
    expect(say({ bridge: true, who: who(net('stopped')), stopped: 'Your proxy is not answering.' }).text).toBe('Your proxy is not answering.')
    for (const o of [{}, { bridge: true, who: who(net('off')) }]) expect(cardModel(content(), o).press).toBe(false)
  })
  it('does not offer a search for a film or a book', () => {
    for (const kind of ['film', 'book']) {
      const m = cardModel(content({ kind }), full())
      expect(m.press).toBe(false)
      expect(texts(m).at(-1)).toBe(T.cannot[kind])
    }
  })
  it('has nothing to look for without a title', () => {
    const m = cardModel(content({ name: '', as: 'untitled' }), full())
    expect(m).toMatchObject({ title: T.head, lost: true, press: false })
    expect(texts(m)).toEqual([T.lost])
  })
})

describe('cardView', () => {
  const h = (tag, props, ...kids) => {
    const el = new El(tag)
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue
      if (k.startsWith('on')) el.listeners[k.slice(2)] = v
      else if (k === 'data') Object.assign(el.attrs, Object.fromEntries(Object.entries(v).map(([a, b]) => ['data-' + a, String(b)])))
      else el.attrs[k] = String(v)
    }
    el.append(...kids)
    return el
  }
  const on = { look: vi.fn(), torrent: vi.fn(), href: to => '#/' + to }
  const draw = m => { const el = new El('section'); el.append(cardView(h, m, on)); return el }
  const keys = el => el.all().map(e => e.attrs['data-k']).filter(Boolean)
  const model = (c, o = { bridge: true, who: who(net()) }) => cardModel(c, o)

  it('always has "open as a torrent": under the card, or beside the press, or alone', () => {
    const under = draw(model(content()))
    expect(keys(under)).toEqual(['lk:look', 'lk:torrent'])
    expect(under.textContent).toContain(T.not)
    const both = draw(model(content({ as: 'both' })))
    expect(keys(both)).toEqual(['lk:look', 'lk:torrent'])
    expect(both.textContent).not.toContain(T.not)
    expect(keys(draw(model(content({ name: '', as: 'untitled' }))))).toEqual(['lk:torrent'])
    for (const o of [{}, { bridge: true, who: who(net('signed-out')) }]) expect(keys(draw(model(content(), o)))).toContain('lk:torrent')
    for (const e of under.all()) e.attrs['data-k'] && e.listeners.click({ detail: 1 })
    expect([on.look.mock.calls.length, on.torrent.mock.calls.length]).toEqual([1, 1])
  })
  it('a double press on "look for it" presses it once, and nothing comes under the second click', () => {
    for (const as of ['card', 'both']) {
      const look = vi.fn(); const torrent = vi.fn()
      const at = m => { const el = new El('section'); el.append(cardView(h, m, { ...on, look, torrent })); return el }
      const before = at(model(content({ as })))
      const press = (el, k, detail) => el.all().find(e => e.attrs['data-k'] === k).listeners.click({ detail })
      press(before, 'lk:look', 1)
      const after = at(model(content({ as }), { bridge: true, who: who(net()), looked: true }))
      expect(keys(after)).toEqual(keys(before))
      press(after, 'lk:look', 2)
      press(after, 'lk:torrent', 2)
      expect([look.mock.calls.length, torrent.mock.calls.length]).toEqual([1, 0])
      press(after, 'lk:torrent', 1)
      expect(torrent).toHaveBeenCalledTimes(1)
    }
  })
  it('puts a stranger’s words in as text', () => {
    const hostile = '<img src=x onerror=alert(1)>'
    const el = draw(model(content({ name: hostile })))
    expect(el.querySelectorAll('img')).toHaveLength(0)
    expect(el.textContent).toContain(hostile)
  })
  it('links the way there', () => {
    expect(draw(model(content(), {})).querySelector('a.link').getAttribute('href')).toBe('#/bridge')
  })
})

describe('shareContent', () => {
  const file = (p, l, m = {}) => {
    const all = { kind: 'audio', artist: 'Nadia Quell', album: 'Harbour Lights', title: p.replace(/\..*/, ''), ...m }
    return { p, l, m: all, x: { artist: all.artist, album: all.album, title: all.title } } // as its tags say
  }
  const entry = (files, more = {}) => ({ h: 'a'.repeat(40), n: 'Folder', files, nw: { n: 'example', s: 'someone', d: 'Their Folder' }, ...more })

  it('is a song by its place, or an album of all the sound, and never says where it was', () => {
    const e = entry([file('Low Tide.flac', 10), file('Lamp.mp3', 20), { p: 'cover.jpg', l: 5, m: { kind: 'image' } }])
    expect(shareContent(e, 0)).toEqual({ kind: 'music', quality: 4, size: 10, artist: 'Nadia Quell', title: 'Low Tide', ext: 'flac' })
    expect(shareContent(e)).toEqual({ kind: 'music', several: true, quality: 0, size: 30, artist: 'Nadia Quell', title: 'Harbour Lights' })
    const c = shareContent(e)
    for (const s of [contentMagnet(c), JSON.stringify(decodeLink(contentShort(c)))]) expect(s).not.toMatch(/someone|Their|example|mote/i)
    expect(shareWords(c)).toBe('Nadia Quell - Harbour Lights')
  })
  it('takes the brackets off a word read from a name, and says where it came from', () => {
    const read = (p, m) => ({ p, l: 3, m: { kind: 'audio', ...m } })
    const one = entry([read('Lamp [kettle77].flac', { artist: 'Nadia Quell (my rips)', title: 'Lamp [v2] {kettle77}' })])
    expect(shareContent(one)).toMatchObject({ artist: 'Nadia Quell', title: 'Lamp', fromName: true })
    expect(shareContent(entry([read('x.flac', {}), read('y.flac', {})], { n: 'Harbour Lights 【kettle77】' }))).toMatchObject({ title: 'Harbour Lights', fromName: true })
    // what the file's tags say, or the owner typed, stays as it is
    const tagged = entry([file('a.flac', 1, { artist: 'Nadia Quell', title: 'Tide (live)' })])
    expect(shareContent(tagged)).toMatchObject({ title: 'Tide (live)' })
    expect(shareContent(tagged).fromName).toBeUndefined()
    const typed = entry([read('a.flac', { title: 'Tide (live)' })], { ov: { 0: { title: 'Tide (live)' } } })
    expect(shareContent(typed).title).toBe('Tide (live)')
  })
  it('says why there is no link', () => {
    const of = (kind, more) => entry([{ p: 'x', l: 1, m: { kind } }], more)
    expect(whyNoLink(of('video'))).toBe(T.noLink.film)
    expect(whyNoLink(of('audio', { cls: { kind: 'audiobook' } }))).toBe(T.noLink.book)
    expect(whyNoLink(of('book'), 0)).toBe(T.noLink.book)
    expect(whyNoLink(of('audio'))).toBe(T.noLink.words)
    for (const x of [null, {}, of('image')]) expect(whyNoLink(x)).toBe(NET_TEXT.share)
  })
  it('falls back to the names it has', () => {
    const one = entry([file('dir/Lamp.flac', 3, { artist: undefined, title: '' })])
    expect(shareContent(one)).toEqual({ kind: 'music', quality: 4, size: 3, artist: '', title: 'Lamp', ext: 'flac', fromName: true })
    const mixed = entry([file('a.flac', 1, { artist: 'A', album: '' }), file('b.flac', 1, { artist: 'B', album: '' })])
    expect(shareContent(mixed)).toMatchObject({ artist: '', title: 'Folder' })
  })
  it('is nothing for what has no such link', () => {
    const video = entry([{ p: 'x.mkv', l: 1, m: { kind: 'video' } }])
    for (const x of [null, {}, video, entry([file('a.mp3', 1)], { cls: { kind: 'audiobook' } }), entry([file('a.mp3', 1, { sample: true })])]) expect(shareContent(x)).toBe(null)
    expect(shareContent(entry([file('a.mp3', 1)]), 4)).toBe(null)
  })
})

/*
 * Every place a magnet or a link is read, or a torrent is begun. app.js has no tests of its own, so this reads it: a new place fails
 * here until somebody has said why a content link cannot get past it.
 */
describe('every way a magnet comes in goes through sourceOfMagnet or the guard behind it', () => {
  const js = new URL('../js/', import.meta.url)
  const sources = Object.fromEntries(readdirSync(js).filter(f => f.endsWith('.js')).map(f => [f, readFileSync(new URL(f, js), 'utf8').split(/\r?\n/)]))
  const NAMED = /^(?:export )?(?:async )?function (\w+)|^(?:export )?const (\w+) = /
  const where = (re, skip = () => false) => {
    const out = new Set()
    for (const [file, lines] of Object.entries(sources)) {
      let fn = ''
      for (const line of lines) {
        const m = NAMED.exec(line)
        if (m) fn = m[1] || m[2]
        if (re.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line) && !skip(line)) out.add(file + ' ' + fn)
      }
    }
    return [...out].sort()
  }
  const body = (file, name) => {
    const lines = sources[file]
    const from = lines.findIndex(l => NAMED.exec(l)?.slice(1).includes(name))
    const to = lines.findIndex((l, i) => i > from && (l === '}' || NAMED.test(l)))
    expect(from, name).toBeGreaterThanOrEqual(0)
    return lines.slice(from, to + 1).join('\n')
  }

  it('readers of magnets and links', () => {
    const readers = /(?<!function )\b(parseMagnet|decodeLink|decodeShare|reduceMagnet|reduceLink)\(/
    expect(where(readers)).toEqual([
      'app.js adopt', // of a torrent already loaded: past the guard
      'app.js handleShare', // short link and #m=: decides here
      'app.js openFromPlugin', // a row, a source's result, open(link): decides here
      'app.js openMagnet', // paste, search field, dialog, address, share target, the app's and a remote's text: decides here
      'app.js pluginDeps', // add to library: refused for an unopened mark
      'app.js showLinkCard', // the card itself
      'bridge.js add', // behind magnetOf
      'cache.js trackersToRestore', // only torrents the bridge already has
      'codec.js copyOf', // the bridge's own link of a torrent already loaded, read to copy it: opens nothing
      'codec.js sourceOfMagnet',
      'handed.js handedText', // gives a page address, which goes through the routes
      'plugin-api.js buildApi', // library.add refuses a mark; open and health.check end in the two above
      'plugin-api.js noteView',
      'plugin-page.js reduceLink',
      'plugin-page.js reduceMagnet',
      'plugin-page.js searchResults',
      'plugin-page.js sourceLink',
      'remotes.js checkTorrent' // another Mote's list: opening a tile goes through showTorrent
    ])
  })
  it('beginners of torrents', () => {
    expect(where(/\bengine\.add\(/)).toEqual(['app.js connectTorrent', 'app.js openTorrentFile']) // a .torrent file is a torrent
  })
  it('the places that decide do', () => {
    for (const name of ['handleShare', 'openMagnet', 'openFromPlugin', 'showLinkCard']) expect(body('app.js', name), name).toContain('sourceOfMagnet(')
    for (const name of ['showTorrent', 'magnetOf', 'healthAsk', 'healthMark']) expect(body('app.js', name), name).toContain('unopened(')
    expect(body('app.js', 'pluginDeps')).toContain('if (unopened(m.hash)) throw')
    expect(body('plugin-api.js', 'buildApi')).toContain('markedHash(link.hash)')
  })
})
