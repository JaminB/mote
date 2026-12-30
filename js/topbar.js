// The header's marks and words: which are shown, what each says and where each stands. Pure, so it is
// unit-tested; app.js gives it the facts and draws the answer.
//
// Two groups. "status" is what this Mote is doing and connected to: each mark leads to the place that
// explains it. "words" is what you can do. On a narrow screen the search field has a line of its own, and
// what comes and goes ("late") stands beside it: on the first line it would push the words onto another.

import { LOOK_TEXT } from './bridge-wait.js'
import { pillTitle } from './bridgeinfo.js'
import { INSTALL_TEXT, UPDATE_TEXT } from './pwa.js'
import { href } from './routes.js'

// Up to this width the header is two lines. style.css says the same number (there is a test).
export const NARROW = 760

const FETCH_TITLE = 'What the bridge is fetching to warm or keep'
const NO_BRIDGE = 'WebRTC peers only. Select for bridge setup.'

/** The bridge mark: a dot. guide: a press opens how to get the bridge, else it goes to href. looking: a paired page has not found it yet. app: inside the Android app. */
export function bridgeMark ({ bridge = false, looking = false, info = null, app = false } = {}) {
  // the Android app has its bridge: nothing to get, the page about it says how it is
  if (app && !bridge) return { id: 'mode', shown: true, live: false, text: LOOK_TEXT.pill, title: LOOK_TEXT.line, href: href.bridge(), guide: false }
  return bridge
    ? { id: 'mode', shown: true, live: true, text: 'bridge', title: pillTitle(info), href: href.bridge(), guide: false }
    : { id: 'mode', shown: true, live: false, text: looking ? LOOK_TEXT.pill : 'webrtc', title: looking ? LOOK_TEXT.title : NO_BRIDGE, href: null, guide: true }
}

const MARK_NAME = 12 // characters of a Mote's name in the mark
const short = name => [...name].length > MARK_NAME ? [...name].slice(0, MARK_NAME - 1).join('').trimEnd() + '…' : name

/**
 * The remote mark: a ring with a dot, teal while connected. remotes: the names of the phones connected to
 * this Mote now. control: the Mote this device is a remote of ({ name, live }: the one connected, else the one used
 * last), or null. With one, a press always opens the remote, whose menu leads on to the phones: the mark then says
 * how that Mote is, and only its title names the phones.
 */
export function remoteMark ({ remotes = [], control = null } = {}) {
  const n = remotes.length
  if (control) {
    const who = control.name || 'another Mote'
    return {
      id: 'remote-mark',
      shown: true,
      live: control.live,
      text: control.live && control.name ? short(control.name) : 'remote',
      title: [control.live ? `This device controls ${who}` : `Open the remote for ${who}`, n && `${remotes.join(', ')} ${n > 1 ? 'are' : 'is'} connected`].filter(Boolean).join('. '),
      href: href.remote()
    }
  }
  return {
    id: 'remote-mark',
    shown: n > 0,
    live: n > 0,
    text: n > 1 ? n + ' remotes' : 'remote',
    title: n ? remotes.join(', ') + (n > 1 ? ' are connected' : ' is connected') : '',
    href: href.devices('remotes')
  }
}

/**
 * The mark for what the bridge holds back (gate.js markOf): it opens its sheet. Always with its word, also on a narrow
 * screen, where it stands with what comes and goes: a glyph alone would not say that nothing is fetched.
 */
export const gateMark = mark => ({ id: 'gate-mark', shown: !!mark, text: mark?.word ?? '', title: mark?.text ?? '', is: mark?.stopped ? 'stopped' : '', icon: mark?.icon ?? '' })

/** The mark for all networks together (netsettings.js netMarkOf): it opens its sheet. Drawn as the marks beside it: on a phone the triangle alone. */
export const netMark = mark => ({ id: 'net-mark', shown: !!mark, text: mark?.word ?? '', title: mark?.text ?? '', is: mark?.is ?? '' })

/**
 * facts: {
 *   bridge, info:  a bridge is connected (not given: not known yet), and what it last said about itself (or null)
 *   app:           inside the Android app (host.js)
 *   looking:       a paired page without its bridge is looking for it
 *   fetching:      fetchingWord() of disk.js, '' when nothing is fetched
 *   gate:          what the bridge holds back, as gate.js markOf has it, or null
 *   net:           is anything offered on a network, as netsettings.js netMarkOf has it, or null
 *   remotes:       names of the phones connected to this Mote
 *   control:       the Mote this device is a remote of, { name, live }, or null
 *   update:        a new version waits for a reload and may say so
 *   install:       the browser offers to install the page
 *   narrow:        the window is at most NARROW wide
 * }
 * -> { order, groups: { status, words, late } }: the boxes in the order they are seen, which is the order
 *    the keyboard takes, and in each box its items ({ id: the element's id, shown, text, title, ... };
 *    text and title only where they are not fixed in index.html).
 */
export function headerModel (facts = {}) {
  const { fetching = '', gate = null, net = null, update = false, install = false, narrow = false } = facts
  const updated = { id: 'update', shown: !!update, text: UPDATE_TEXT.button, title: UPDATE_TEXT.title }
  const fetch = { id: 'fetching', shown: !!fetching && !gate?.stopped, text: fetching, title: FETCH_TITLE, href: href.bridge() }
  const installs = { id: 'install', shown: !!install, text: INSTALL_TEXT.button, title: INSTALL_TEXT.title }
  // until the page has asked for the bridge nothing is said about it: another fact may come first
  const marks = [{ ...bridgeMark(facts), shown: facts.bridge !== undefined }, netMark(net), remoteMark(facts)]
  const held = gateMark(gate)
  const words = ['btn-open', 'settings-link', 'help-link'].map(id => ({ id, shown: true }))
  return narrow
    ? { order: ['status', 'words', 'search', 'late'], groups: { status: marks, words, late: [held, fetch, updated, installs] } }
    : { order: ['search', 'status', 'words', 'late'], groups: { status: [updated, fetch, held, ...marks], words: [...words, installs], late: [] } }
}
