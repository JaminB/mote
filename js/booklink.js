// A link out of a book is a stranger's. Which ones the reader is asked about: only an address on the web, and never one
// that leads into the user's own network, to this computer or to Mote itself, where a pressed link is a request to the
// router, the bridge or a pairing. The address is read as the browser reads it (`new URL`), which writes every spelling of
// an IPv4 address the same way. A public name that a server points at a private address cannot be told apart here. Pure.
import { LOCAL_SUFFIX } from './plugin-manifest.js'

/** Where Mote itself is; the address the page is on is added by the page. */
export const MOTE_SITES = Object.freeze(['mote.watch', 'jaminb.github.io', 'appassets.androidplatform.net'])
const NEVER = [...LOCAL_SUFFIX.filter(s => !['onion', 'test', 'invalid', 'example'].includes(s)), 'fritz.box']

const under = (host, name) => host === name || host.endsWith('.' + name)

function inward (ip) {
  const [a, b, c] = ip
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || (b === 0 && c === 0))) || (a === 198 && (b === 18 || b === 19))
}

/**
 * address: of a link of the book. own: host names of this copy of Mote.
 * -> { ask: true, host, href } the reader is asked; { never: true } Mote says that it does not open it; null: no web address.
 */
export function bookLink (address, own = []) {
  let u
  try { u = new URL(address) } catch { return null }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || !u.hostname) return null
  const host = u.hostname
  const name = host.replace(/\.+$/, '').toLowerCase()
  const no = { never: true }
  // an IPv6 address is no name: none is offered, whatever it points at
  if (name.startsWith('[') || !name.includes('.')) return no
  if (/^\d+\.\d+\.\d+\.\d+$/.test(name) && inward(name.split('.').map(Number))) return no
  if (NEVER.some(s => under(name, s))) return no
  if ([...MOTE_SITES, ...own.filter(Boolean).map(s => s.toLowerCase())].some(s => under(name, s))) return no
  return { ask: true, host, href: u.href }
}

export const LINK_TEXT = {
  ask: host => `Open ${host} in your browser?`,
  never: 'Mote does not open this link. It leads into your own network or to Mote itself, where a book has no business.',
  open: 'open',
  copy: 'copy the address',
  copied: 'copied',
  failed: 'could not copy',
  no: 'no'
}
