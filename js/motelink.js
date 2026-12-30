// A Mote link someone pasted or typed, wherever it lands: a connect link (#c=), a join or play link (#j=), a remote's
// pairing link (#p=), a bridge's (#b=), a share link. All but the last carry a key, so they are never a search: a search is in the address bar,
// in the history, and read by search plugins. Pure; app.js opens the dialog each one has.
import { parseJoin } from './remotes.js'
import { parsePair } from './pad-pair.js'
import { parseConnect } from './connect.js'
import { parseRoute, sharedHash, SHARED_MAX } from './routes.js'

export const BAD_LINK = 'That Mote link is not complete. Copy it again.'
const BRIDGE = /#b=(\d{2,5}\.[0-9a-f]{32})(?![0-9A-Za-z])/
const CONNECT = /(?:#|%(?:25)*23)c(?:=|%(?:25)*3d)/i
// what is left of a link that does not parse still holds its key, or a part of it: cut short, still being typed, encoded
const PART = /(?:#|%(?:25)*23)[bcjp](?:=|%(?:25)*3d)|(?:^|[^0-9a-z])p[0-9a-f]{32}(?![0-9a-z])|(?:\d{1,3}\.){4}\d{4,5}\.p?[0-9a-f]{2}/i

// percent-encoded, as another app or a share sheet hands a link on; what does not decode stays as it is
const decoded = t => t.replace(/(?:%[0-9a-f]{2})+/gi, x => { try { return decodeURIComponent(x) } catch { return x } })

/** -> { kind: 'connect' | 'join' | 'remote' | 'bridge' | 'share' | 'bad', value }, or null: no Mote link in this text. Also one encoded once or twice. */
export function linkIn (text, offered) {
  const t = String(text ?? '').slice(0, SHARED_MAX); const once = decoded(t)
  let bad = null
  for (const x of new Set([t, once, decoded(once)])) {
    const link = plainLink(x, offered)
    if (link && link.kind !== 'bad') return link
    bad ??= link
  }
  return bad
}
function plainLink (t, offered) {
  const bridge = BRIDGE.exec(t)
  if (bridge) return { kind: 'bridge', value: bridge[1] }
  // before its halves: each alone would be found in it, also while it is encoded
  if (CONNECT.test(t)) { const connect = parseConnect(t); return { kind: connect ? 'connect' : 'bad', value: connect } }
  const pair = parsePair(t)
  if (pair) return { kind: 'remote', value: pair }
  const join = parseJoin(t)
  if (join) return { kind: 'join', value: join }
  if (PART.test(t)) return { kind: 'bad', value: null }
  const share = sharedHash(t, offered)
  return share && !share.startsWith('#magnet:') ? { kind: 'share', value: share } : null
}

/**
 * The link an address holds that must not stay there -> { link, hash: what the address becomes }, or null. A link with a
 * key as the fragment, or any link that was once searched for. A share link's own address (#m=, bare) is a page like any.
 */
export function addressLink (hash) {
  const h = String(hash ?? '')
  const link = linkIn(/^#[bcjp]=/.test(h) ? h : parseRoute(h).query?.q)
  return link && { link, hash: link.kind === 'join' ? '#/devices' : '#/' }
}
