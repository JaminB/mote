// The front page: what home says to somebody with no bridge and an empty library, and what #/about says to anybody.
// Which parts there are, their order and every word are decided here (tested); app.js draws them. The steps for the
// bridge are platform.js's own, never a second copy.
import { bridgeNotice, NOTICE_TEXT } from './onboard.js'
import { BUILDS, SOURCE, downloadUrl } from './platform.js'

// Below this the parts stand under each other (style.css has the same number).
export const NARROW = 900

// Until bridge 0.10.1 is out: the bridge people download pairs with Mote's first address only. Goes with that release,
// and with it `elsewhere` below and its callers.
export const ELSEWHERE = {
  host: 'mote.watch',
  text: 'For now the bridge works with Mote at its first address, jaminb.github.io/mote: the tab it opens is there, already paired, so carry on in that tab.'
}
/** What to say about the bridge at this address, or ''. host: location.hostname. */
export const elsewhere = host => host === ELSEWHERE.host ? ELSEWHERE.text : ''

const doc = (text, page) => ({ text, page }) // a page of docs/

// A text with words in bold or as code is a list: 'plain', { b }, { code }.
export const FRONT_TEXT = {
  // the headline and its paragraph: one pair
  title: 'paste a link. press play.',
  lead: 'Mote turns a magnet link into something you watch: a film with its cover, an album in order, a book that remembers your place. The site holds nothing of its own. Your library is kept on your computer; Mote has no server to send it to.',
  drop: 'Drop a .torrent anywhere',
  choose: 'choose file',
  sample: 'play the sample',
  import: 'import a library',
  how: doc('how this works', 'getting-started'),
  about: 'about Mote',
  sampleNote: 'The sample is Sintel, a short film by the Blender Foundation (CC BY). It plays without the bridge.',

  bridge: 'the bridge',
  bridgeLead: 'On its own, a browser can reach only a few of the people sharing a torrent, and for most torrents that is nobody. The bridge is a small program on your computer that reaches the rest, the way any BitTorrent program does. A link that found nobody can start to play.',
  bridgeOwn: 'It keeps what you played on disk, so the second evening needs nobody at all. And it answers Mote only, and only from this computer.',
  corner: ['The few a browser reaches by itself are called WebRTC peers. That is the ', { code: 'webrtc' }, ' in the corner; it turns to ', { code: 'bridge' }, ' once the bridge is running.'],
  download: label => `download for ${label}`,
  copy: lines => `copy the ${lines} lines`,
  copied: 'copied',
  copyFailed: 'Could not copy. Select the text instead.',
  termux: 'set it up in Termux',
  termuxNote: lines => `It runs inside Termux, a terminal app: ${lines} lines to paste.`,
  unknown: 'choose your system',
  others: 'other systems',
  started: 'I’ve started it',
  bridgeHow: doc('how the bridge works', 'bridge'),
  ios: 'There is no bridge for iPhone and iPad. Mote plays here what WebRTC peers offer.',
  remote: { before: 'Or keep the bridge on a computer and ', link: doc('use this phone as its remote', 'remotes'), after: '.' },
  without: 'Without it, Mote still plays whatever those few offer.',
  withoutFolded: 'Without it, Mote still plays whatever WebRTC peers offer: the few people sharing a torrent that a browser reaches by itself.',
  decline: 'continue without the bridge',
  get: 'get the bridge',
  connected: 'The bridge is connected.',
  connectedLink: 'its page',

  plugins: 'plugins',
  pluginsLead: n => `${n} today, both from Mote’s own repository. Nothing installs until you have read what it asks for.`,
  see: 'look before installing',
  seeing: 'looking…',
  installed: 'installed',
  pluginsAdd: 'A press adds that repository, github.com/JaminB/mote, to your list.',
  pluginsNote: 'Each plugin runs sealed off from the page and can reach only the sites it names.',
  pluginsHow: doc('how plugins work', 'plugins'),
  pluginGone: 'That plugin is not in Mote’s repository now.',
  repoFailed: why => `Could not read Mote’s repository: ${why}`,

  open: 'open source',
  openLead: 'Mote is open source, all of it: the page, the bridge, both plugins. The license is MIT, and it does not expire: every version ever published stays free to use, to change and to pass on.',
  openNote: 'Nothing to buy, no account to make. Read it, or make it yours.',

  privacy: 'BitTorrent is not private: the peers and trackers you connect to see your address and which torrent it is.',
  privacyLink: doc('what Mote sends, and to whom', 'privacy')
}

/** The plugins of Mote's own repository (mote-plugins.json; a test compares them). */
export const FRONT_PLUGINS = [
  { id: 'io.github.jaminb.archive-search', name: 'Internet Archive', text: ['Decades of film, music and books read aloud, one search away. Mote’s own search box reaches the Archive’s feature films, recordings and LibriVox audiobooks, and a tab of shelves is there for wandering. It contains no code. Needs the bridge; not every title has someone sharing it.'] },
  { id: 'io.github.jaminb.subtitles', name: 'Subtitles', text: ['Press ', { b: 'subtitles' }, ' while a film plays and they are on the picture: twenty languages, no account, and a nudge earlier or later when the timing is off.'] }
]

const COUNT = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
const count = n => COUNT[n] || String(n)
const capital = s => s[0].toUpperCase() + s.slice(1)
const codeOf = b => b.steps.find(s => s.code)?.code || ''

/** The one button for a system, and the steps under it. platform: currentPlatform(). */
function offer (platform) {
  const b = BUILDS[platform]
  if (!b) return { button: { do: 'choose', text: FRONT_TEXT.unknown }, steps: [], note: '' }
  if (platform === 'windows') return { button: { do: 'download', text: FRONT_TEXT.download(b.label), href: downloadUrl(platform) }, steps: b.steps, note: '' }
  const code = codeOf(b); const lines = count(code.split('\n').length)
  // Termux itself has to be installed first: its steps are for the dialog
  if (platform === 'android') return { button: { do: 'choose', text: FRONT_TEXT.termux }, steps: [], note: FRONT_TEXT.termuxNote(lines) }
  return { button: { do: 'copy', text: FRONT_TEXT.copy(lines), code }, steps: b.steps, note: '' }
}

function bridgePart ({ about, notice, bridge, looking, platform, narrow, host }) {
  const part = { id: 'bridge', title: FRONT_TEXT.bridge, how: FRONT_TEXT.bridgeHow }
  if (about && bridge) return { ...part, state: 'connected', lead: FRONT_TEXT.bridgeLead, own: FRONT_TEXT.bridgeOwn }
  if (about && looking) return { ...part, state: 'looking', lead: FRONT_TEXT.bridgeLead, own: FRONT_TEXT.bridgeOwn }
  if (!about && notice === 'front-folded') return { ...part, state: 'folded' }
  if (platform === 'ios') return { ...part, state: 'ios', lead: FRONT_TEXT.ios, remote: FRONT_TEXT.remote }
  const required = notice === 'front-required'; const place = elsewhere(host)
  return {
    ...part,
    state: 'offer',
    lead: FRONT_TEXT.bridgeLead,
    own: FRONT_TEXT.bridgeOwn,
    required: required && NOTICE_TEXT.required,
    ...offer(platform),
    place, // no bridge will answer here then: nothing says that it could
    started: !place,
    remote: platform === 'android' && FRONT_TEXT.remote,
    corner: !required && !narrow && !place && FRONT_TEXT.corner, // a narrow header has only the dot, without its word
    without: !required && FRONT_TEXT.without,
    decline: !required && !about
  }
}

const pluginsPart = installed => ({
  id: 'plugins',
  title: FRONT_TEXT.plugins,
  lead: FRONT_TEXT.pluginsLead(capital(count(FRONT_PLUGINS.length))),
  list: FRONT_PLUGINS.map(p => ({ ...p, installed: installed.includes(p.id) }))
})

/**
 * facts: {
 *   about:      #/about: the whole page, whatever the library and the bridge are
 *   bridge, looking, platform, declined, webrtc: as bridgeNotice takes them (onboard.js)
 *   empty:      nothing in the library, and no linked library lists anything
 *   host:       location.hostname
 *   narrow:     the window is under NARROW: the parts stand under each other, plugins before the bridge
 *   installed:  ids of the installed plugins, or null where plugins cannot run
 * }
 * -> null: home shows the library. Else { whole, box, parts }: whole: the headline and all of it, else only the box
 *    with its line (a paired bridge); box: the field for a link (left out where this page cannot play one); parts in
 *    the order they are read and reached by keyboard.
 */
export function frontModel ({ about = false, bridge = false, looking = false, platform = null, declined = false, webrtc = true, empty = true, host = '', narrow = false, installed = [] } = {}) {
  const notice = bridgeNotice({ bridge, looking, platform, view: 'home', declined, webrtc, empty })
  const whole = about || notice.startsWith('front')
  const plugins = installed && pluginsPart(installed)
  if (!whole) return empty ? { whole, box: true, parts: bridge && installed && !installed.length ? [plugins] : [] } : null
  const required = !bridge && !webrtc && platform !== 'ios'
  const first = bridgePart({ about, notice: about && required ? 'front-required' : notice, bridge, looking, platform, narrow, host })
  const parts = narrow && !required ? [plugins, first] : [first, plugins]
  return {
    whole,
    box: bridge || webrtc,
    parts: [...parts, { id: 'open', title: FRONT_TEXT.open, lead: FRONT_TEXT.openLead, note: FRONT_TEXT.openNote, href: SOURCE.repo, text: SOURCE.repo.replace('https://', '') }].filter(Boolean)
  }
}
