// What another app handed to the Android app (js/host.js createTaker), read and not opened: the page first asks, with the name in the
// question. Text, names and bytes are a stranger's.
import { decodeLink, encodeLink, decodeShare, encodeShare, parseMagnet, netFromHash } from './codec.js'
import { parseRoute, sharedHash } from './routes.js'
import { torrentInfo, sha1hex } from './source-torrent.js'
import { cleanText } from './remotes.js'
import { parseConnect } from './connect.js'

const NAME = 80
const CODE_MAX = 1024 // core's Incoming.MAX_CODE
const CODE = /^mote:#c=[A-Za-z0-9._~&=-]+$/

/**
 * A `mote:` address another app sent -> the connect link it holds (connect.js parseConnect), or null: anything else. It holds
 * keys: nobody prints or stores the text, and the page asks before it uses one.
 */
export function handedCode (text) {
  const t = String(text ?? '')
  return t.length <= CODE_MAX && CODE.test(t) ? parseConnect(t) : null
}

/**
 * -> null (nothing Mote opens) | { hash, name, target: the fragment that opens it }. A link's wish to play at once is taken out: nobody
 * here pressed play. Links that carry a key are not known (sharedHash): a code has its own way in (handedCode).
 */
export async function handedText (text, offered) {
  const target = sharedHash(text, offered)
  const r = target && parseRoute(target, offered)
  try {
    // a network's own link: its card is the question, so no other one stands before it
    if (r?.view === 'netlink') return { net: netFromHash(r.value), target }
    if (r?.view === 'magnet') {
      const m = parseMagnet(r.uri)
      return m && { hash: m.hash, name: cleanText(m.name, NAME), target }
    }
    if (r?.view !== 'share') return null
    const s = { ...(r.v === 2 ? decodeLink(r.value) : await decodeShare(r.value)), play: false }
    return { hash: s.hash, name: cleanText(s.name, NAME), target: r.v === 2 ? '#' + encodeLink(s) : '#m=' + await encodeShare(s) }
  } catch { return null } // a damaged link
}

/** -> { hash, name } of a .torrent file, or null: too large to look into here, or not one (the bridge says so when it is opened). */
export async function handedTorrent (bytes) {
  try { const t = await torrentInfo(bytes, sha1hex); return { hash: t.infoHash, name: cleanText(t.name, NAME) } } catch { return null }
}
