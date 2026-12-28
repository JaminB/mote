// The icon beside the details of what plays, and the panel it opens with the picture of the peers (swarm.js): when it is
// there, whether it moves, what the panel says and where it stands. Pure; app.js owns the elements and reads the clock.
import { fmtSpeed, plural } from './format.js'
import { fromText } from './stages.js'

export const MOVES_FOR = 3000 // it goes on moving this long after the last byte: a short gap does not stop it
export const LEAVES_AFTER = 5000 // it goes only after there was nothing to show for this long: a lone peer that comes and goes does not make it blink
export const KNOWN_AFTER = 1000 // the bridge has told by now whether it has the file

/**
 * One for each player. -> (facts, now in ms) -> { shown, coming }
 * key: the file; bridge: through the bridge; known: the bridge has said what it has of the file; whole: all of it is here;
 * peers: the strangers connected; mote: one of your other Motes gives pieces now (its name, or ''), else null; down: bytes a second.
 * Without the bridge only peers of the page's own can be drawn; with it also that nobody is there yet.
 */
export function peersIcon () {
  let key = null; let since = 0; let shown = false; let had = 0; let moved = -Infinity
  return (f, now) => {
    if (f.key !== key) { key = f.key; since = now; shown = false; moved = -Infinity }
    const fed = f.peers > 0 || f.mote != null
    const wants = fed || (!!f.bridge && !f.whole && (!!f.known || now - since >= KNOWN_AFTER))
    if (wants) { shown = true; had = now } else if (now - had >= LEAVES_AFTER) shown = false
    if (f.down > 0) moved = now
    return { shown, coming: shown && now - moved < MOVES_FOR }
  }
}

/** Its name for a screen reader, and its tooltip. */
export const iconName = ({ coming = false, whole = false } = {}) => 'Peers: ' + (coming ? 'data is coming in' : whole ? 'all of it is here' : 'nothing comes in now')

/** What the panel says under the picture. opening: it does not play yet. -> { head, detail } */
export function panelWords ({ whole = false, opening = false, peers = 0, mote = null, down = 0 } = {}) {
  const fed = peers > 0 || mote != null
  const speed = down > 0 ? fmtSpeed(down) + (fed ? ' ' + fromText(peers, mote) : '') : ''
  const count = mote != null ? fromText(peers, mote) : peers > 0 ? plural(peers, 'peer') + ' connected' : ''
  // the bytes that still come are for another file of the same torrent
  if (whole) return { head: 'all of it is here', detail: speed ? 'the rest of the torrent: ' + speed : count }
  if (speed) return { head: 'coming in', detail: speed }
  if (fed) return { head: 'waiting for data', detail: count }
  return { head: opening ? 'finding peers' : 'no peers now', detail: '' }
}

export const PAD = 16; export const WORDS = 60 // around the panel's content, and the two lines under the picture
export const MOST = 224; const LEAST = 112
/**
 * The picture's side, 0 when there is no room for one: then the panel is its words. room: { left, top, right, bottom },
 * what of the window the panel may cover: never the player's own buttons.
 */
export function pictureSide (room) {
  const d = Math.min(MOST, room.right - room.left - 2 * PAD, room.bottom - room.top - 2 * PAD - WORDS)
  return d >= LEAST ? 2 * Math.floor(d / 2) : 0 // even, so the square in the middle has sharp edges
}
/** Where the panel stands: under or over its icon's middle (x) as far as the room lets it. up: at the room's lower edge. -> { left, top } */
export function panelPlace ({ room, w, h, x, up }) {
  return {
    left: Math.round(Math.max(room.left, Math.min(x - w / 2, room.right - w))),
    top: Math.round(up ? Math.max(room.top, room.bottom - h) : room.top)
  }
}
