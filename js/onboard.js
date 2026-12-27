// Bridge first: what a visitor without a bridge is shown, and where. Pure, so it is unit-tested;
// app.js only renders the answer.
//
// Most swarms have no WebRTC peers, so without the bridge most torrents find nobody. A visitor
// who has not chosen to go without it sees how to get it before the box to open a link.

export const PREF = 'noBridge' // library pref: set once the visitor chose to continue without the bridge

/**
 * facts: {
 *   bridge:    a bridge is connected
 *   looking:   none is, but this browser is paired with one and is looking for it (bridge-wait.js)
 *   platform:  currentPlatform() result: a BUILDS key, 'ios' or null (unknown)
 *   view:      'home' | 'torrent' | 'other'  (torrent includes arriving by a #m= share link)
 *   declined:  the visitor chose "continue without the bridge" before
 *   webrtc:    in-page WebTorrent can run here (secure context, WebRTC, service worker)
 * }
 * -> 'none'      nothing
 *    'looking'   one line: it is being looked for; never an offer to install what is there
 *    'panel'     the bridge panel above the open box, with "continue without the bridge"
 *    'required'  the bridge panel with no way round it: in-page streaming cannot run here
 *    'banner'    one compact line at the top of the view, linking to the full help
 *    'ios'       one quiet line: this device can only use WebRTC peers
 */
export function bridgeNotice ({ bridge = false, looking = false, platform = null, view = 'home', declined = false, webrtc = true } = {}) {
  if (bridge) return 'none'
  if (looking) return view === 'other' ? 'none' : 'looking'
  // iOS cannot run a local program a page can reach, so there is nothing to offer: never block.
  if (platform === 'ios') return view === 'home' ? 'ios' : 'none'
  if (!webrtc) return view === 'other' ? 'none' : 'required'
  if (declined) return 'none'
  if (view === 'home') return 'panel'
  if (view === 'torrent') return 'banner'
  return 'none'
}

// Words for each answer, kept here so the panel, the banner and the dialog say the same thing.
export const NOTICE_TEXT = {
  panel: 'Most torrents need the bridge. A browser on its own only reaches WebRTC peers, and most swarms have none.',
  required: 'This browser cannot stream on its own here (that needs https, WebRTC and service workers). Start the bridge and open its pairing link.',
  banner: 'Without the bridge only WebRTC peers are reachable, and most torrents have none.',
  ios: 'iPhone and iPad cannot run the bridge, so this device only reaches WebRTC peers. Many torrents will find none.',
  decline: 'WebRTC peers only. Many torrents will find no peers.'
}

/** What "I've started it" reports after probing again. found: the probe reached a bridge. */
export function recheckMessage (found) {
  return found
    ? 'Bridge connected.'
    : 'No bridge found yet. When the bridge starts it opens a pairing link in your browser; if no tab opened, open the link it prints.'
}
