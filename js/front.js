// The front page: what home says to somebody with no bridge and an empty library, and what #/about says to anybody.
// Which parts there are, their order and every word are decided here (tested); app.js draws them. The steps for the
// bridge are platform.js's own, never a second copy.
import { bridgeNotice, NOTICE_TEXT } from './onboard.js'
import { BUILDS, downloadUrl } from './platform.js'

// How many tiles stand side by side from which width of the window on: a tile is never under 260 px.
export const FRONT_COLS = [[1200, 4], [900, 3], [640, 2]]

const doc = (text, page) => ({ text, page }) // a page of docs/

export const FRONT_TEXT = {
  // the headline and its paragraph: one pair
  title: 'paste a link. press play.',
  lead: place => `Mote turns a magnet link into something you watch, and keeps your library ${place}. This site hosts nothing of its own.`,
  leadApp: 'Mote turns a magnet link into something you watch, and keeps your library on this device. It hosts nothing of its own.',
  computer: 'on your computer',
  device: 'on this device',
  choose: 'choose a .torrent',
  sample: 'play the sample',
  sampleNote: 'Sintel, a short film by the Blender Foundation (CC BY). It plays without the bridge.',
  import: 'import a library',
  how: doc('how this works', 'getting-started'),
  about: 'about Mote',

  bridge: 'the bridge',
  bridgeLead: 'On its own, a browser reaches few of the people sharing a torrent. The bridge, a small program you install, reaches the rest.',
  download: label => `download for ${label}`,
  install: label => `install on ${label}`,
  unknown: 'choose your system',
  others: 'other systems',
  started: 'I’ve started it',
  decline: 'continue without it',
  declineLong: 'continue without the bridge',
  get: 'get the bridge',
  ios: 'There is no bridge for iPhone and iPad. Mote plays here what WebRTC peers offer.',
  remote: { before: 'Or keep the bridge on a computer and ', link: doc('use this phone as its remote', 'remotes'), after: '.' },
  connected: 'The bridge is connected.',
  connectedLink: 'its page',
  corner: ['The ', { code: 'webrtc' }, ' dot in the header turns to ', { code: 'bridge' }, ' once it is running.'], // in the bridge dialog
  bridgeHow: doc('how the bridge works', 'bridge'),

  plugins: 'plugins',
  pluginsLead: 'From Mote’s own repository, which a press adds to your list. Nothing installs until you agree.',
  see: 'look before installing',
  seeing: 'looking…',
  installed: 'installed',
  other: 'other plugins',
  all: n => `all ${n} plugins`,
  pluginsHow: doc('how plugins work', 'plugins'),
  pluginGone: 'That plugin is not in Mote’s repository now.',
  pluginFailed: why => `Could not read that plugin: ${why}`,
  repoFailed: why => `Could not read Mote’s repository: ${why}`,

  open: 'Mote’s own code is MIT, free for good',
  credits: 'The converter that comes with it, FFmpeg, is GPL-2.0-or-later. The sample is Sintel, a short film by the Blender Foundation (CC BY).', // on #/about; vendor/README.md
  privacy: 'BitTorrent is not private: peers see your address',
  privacyLink: doc('what Mote sends', 'privacy')
}

/** The plugins of Mote's own repository, a tile each (a test compares them with mote-plugins.json). noPlay: not offered here in the app from Google Play. */
export const FRONT_PLUGINS = [
  { id: 'io.github.jaminb.archive-search', name: 'Free to Share', tagline: 'Films, audiobooks and live concerts. Needs the bridge; not every title is being shared.' },
  { id: 'io.github.jaminb.subtitles', name: 'Subtitles', noPlay: true, tagline: 'Find subtitles while a film plays. Twenty languages, no account.' },
  { id: 'io.github.jaminb.xray', name: 'Cast and facts', tagline: 'Who is in a film or show, and where else you have them. No account.' },
  { id: 'io.github.jaminb.music-visualizer', name: 'Music Visualizer', tagline: 'Twelve visualizations that move with your music, from rings to a skyline.' },
  { id: 'io.github.jaminb.proxy-finder', name: 'Proxy Finder', noPlay: true, tagline: 'Looks for free proxies, which are strangers’ computers. Needs the bridge on this computer.' }
]

/**
 * How n plugins stand where at most `most` tiles fit side by side: at most two rows (four tiles on a phone), and a last
 * tile that leads to the plugins page and takes the rest of its row, so the right edge is always even.
 * -> { shown, cols, span }: plugins shown, columns, and how many of them the last tile takes.
 */
export function tileGrid (n, most) {
  const shown = Math.min(n, Math.max(4, 2 * most) - 1); const cells = shown + 1
  if (most < 2 || cells <= most) return { shown, cols: most < 2 ? 1 : cells, span: 1 }
  let best = null
  for (let cols = most; cols > 1; cols--) {
    const span = (cols - cells % cols) % cols + 1
    if (Math.ceil(cells / cols) <= 2 && (!best || span < best.span)) best = { shown, cols, span }
  }
  return best
}

/** One plugin of a repository as app.js holds it ({ list, error }): { entry } when it can be offered, else { error }: words. */
export function pluginIn (repo, id) {
  const entry = repo?.list?.plugins.find(p => p.id === id)
  if (entry?.manifest) return { entry }
  if (entry) return { error: FRONT_TEXT.pluginFailed(entry.errors.join(' ')) }
  return { error: repo?.error ? FRONT_TEXT.repoFailed(repo.error) : FRONT_TEXT.pluginGone }
}

/** The one button for a system: Windows gets the file at once, the others the dialog with the lines to paste. */
function button (platform) {
  const b = BUILDS[platform]
  if (!b) return { text: FRONT_TEXT.unknown }
  return platform === 'windows' ? { text: FRONT_TEXT.download(b.label), href: downloadUrl(platform) } : { text: FRONT_TEXT.install(b.label) }
}

function bridgePart ({ about, notice, bridge, looking, platform, webrtc, door }) {
  const part = { title: FRONT_TEXT.bridge, lead: FRONT_TEXT.bridgeLead }
  if (about && bridge) return { ...part, state: 'connected' }
  if (about && looking) return { ...part, state: 'looking' }
  if (platform === 'ios') return { ...part, state: 'ios', lead: webrtc ? FRONT_TEXT.ios : NOTICE_TEXT.required, remote: FRONT_TEXT.remote }
  if (!about && notice === 'front-folded') return { ...part, state: 'folded' }
  return {
    ...part,
    state: 'offer',
    required: !webrtc && NOTICE_TEXT.required,
    button: button(platform),
    others: !!BUILDS[platform],
    started: !door,
    door,
    decline: webrtc && !about
  }
}

function pluginsPart (installed, all, cols) {
  const { shown, ...grid } = tileGrid(all.length, cols)
  return { ...grid, list: all.slice(0, shown).map(p => ({ ...p, installed: installed.includes(p.id) })), more: shown < all.length ? FRONT_TEXT.all(all.length) : FRONT_TEXT.other }
}

/** Only the field for a link: also for home with a library it can show nothing of (a linked one that lists only a PDF). */
export const BOX_ONLY = { whole: false, box: true, bridge: null, plugins: null }

/**
 * facts: {
 *   about:      #/about: the whole page, whatever the library and the bridge are
 *   bridge, looking, platform, declined, webrtc: as bridgeNotice takes them (onboard.js)
 *   empty:      nothing in the library, and no linked library lists anything
 *   cols:       how many tiles fit side by side (FRONT_COLS)
 *   door:       the button that asks the bridge on this computer for its pairing is there (door.js): it stands for "started"
 *   installed:  ids of the installed plugins, or null where plugins cannot run
 * }
 * plugins: the ones that can be shown.
 * -> null: home shows the library. Else { whole, lead, box, bridge, plugins }: whole: the headline and all of it, else
 *    only the box with its line (a paired bridge); box: the field for a link (left out where this page cannot play
 *    one); bridge: its panel, or null; plugins: their tiles, or null.
 */
export function frontModel ({ about = false, bridge = false, looking = false, platform = null, declined = false, webrtc = true, empty = true, cols = 4, installed = [], door = false } = {}, plugins = FRONT_PLUGINS) {
  const notice = bridgeNotice({ bridge, looking, platform, view: 'home', declined, webrtc, empty })
  const whole = about || notice.startsWith('front')
  if (!whole && !empty) return null
  const tiles = installed && (whole || (bridge && !installed.length)) ? pluginsPart(installed, plugins, cols) : null
  if (!whole) return { ...BOX_ONLY, plugins: tiles }
  return {
    whole,
    lead: FRONT_TEXT.lead(['android', 'ios'].includes(platform) ? FRONT_TEXT.device : FRONT_TEXT.computer),
    box: bridge || webrtc,
    bridge: bridgePart({ about, notice, bridge, looking, platform, webrtc, door }),
    plugins: tiles
  }
}

/** The same inside the Android app, which has its bridge: the headline, the field and the plugins, no word about the bridge. channel: host.js. */
export function appFrontModel (facts, channel, all = FRONT_PLUGINS) {
  const plugins = channel === 'play' ? all.filter(p => !p.noPlay) : all
  return facts.about || facts.empty ? { ...frontModel({ ...facts, about: true }, plugins), lead: FRONT_TEXT.leadApp, box: true, bridge: null } : null
}
