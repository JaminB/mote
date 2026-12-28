// Bridge first: what a visitor without a bridge is shown, and where. Pure, so it is unit-tested;
// app.js only renders the answer.
//
// Most swarms have no WebRTC peers, so without the bridge most torrents find nobody. A visitor with nothing here yet
// gets the front page (front.js), which says how to get it; a library is never hidden behind that.

export const PREF = 'noBridge' // library pref: set once the visitor chose to continue without the bridge

/**
 * facts: {
 *   bridge:    a bridge is connected
 *   looking:   none is, but this browser is paired with one and is looking for it (bridge-wait.js)
 *   app:       inside the Android app, which has the bridge: it can only be waited for, never fetched
 *   platform:  currentPlatform() result: a BUILDS key, 'ios' or null (unknown)
 *   view:      'home' | 'torrent' | 'other'  (torrent includes arriving by a #m= share link)
 *   declined:  the visitor chose "continue without the bridge" before
 *   empty:     nothing in the library yet, nor in a linked one (home)
 *   webrtc:    in-page WebTorrent can run here (secure context, WebRTC, service worker)
 * }
 * -> 'none'      nothing
 *    'looking'   one line: it is being looked for; never an offer to install what is there
 *    'front'     the front page, with how to get the bridge and "continue without the bridge"
 *    'front-folded'    the same page, the bridge down to one line: it was declined
 *    'front-required'  the same page, the bridge first and no way round it: in-page streaming cannot run here
 *    'banner'    one compact line at the top of the view, linking to the full help
 *    'required'  the same line, saying that this page cannot stream on its own
 *    'ios'       one quiet line: this device can only use WebRTC peers
 */
export function bridgeNotice ({ bridge = false, looking = false, app = false, platform = null, view = 'home', declined = false, webrtc = true, empty = true } = {}) {
  if (bridge) return 'none'
  if (looking || app) return view === 'other' ? 'none' : 'looking'
  // iOS cannot run a local program a page can reach, so there is nothing to offer: never block.
  const front = view === 'home' && empty
  if (platform === 'ios') return front ? 'front' : view === 'home' ? 'ios' : 'none'
  if (view === 'other') return 'none'
  if (!webrtc) return front ? 'front-required' : 'required'
  if (declined) return front ? 'front-folded' : 'none'
  return front ? 'front' : 'banner'
}

// Words for each answer, kept here so the front page, the banner and the dialog say the same thing.
export const NOTICE_TEXT = {
  required: 'This browser cannot stream on its own here (that needs https, WebRTC and service workers). Start the bridge and open its pairing link.',
  banner: 'Without the bridge only WebRTC peers are reachable, and most torrents have none.',
  ios: 'iPhone and iPad cannot run the bridge, so this device only reaches WebRTC peers. Many torrents will find none.'
}

/** What "I've started it" reports after probing again. found: the probe reached a bridge. */
export function recheckMessage (found) {
  return found
    ? 'Bridge connected.'
    : 'No bridge found yet. When the bridge starts it opens a pairing link in your browser; if no tab opened, open the link it prints.'
}
