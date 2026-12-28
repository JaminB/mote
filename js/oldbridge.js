// A bridge from before 0.10.1 answers Mote's first address only. On mote.watch the page sees just a failed request,
// the same as with no bridge at all; a request whose answer it may not read tells the two apart. Pure: bridge.js
// passes fetch and the saved port, bridge-wait.js says the words.

export const NEW_HOST = 'mote.watch'
export const ASK_MS = 4000

/**
 * Does something answer at the bridge's place, and refuse this page? host: location.hostname; root: 'http://127.0.0.1:<port>/';
 * token: the pairing's; get: fetch. First a request as the page makes them: any answer the page may read, also "wrong
 * token", is a bridge that lets this address in. Only one refused at once is asked about again, without the token and
 * without reading the answer. Another program on that port looks the same: the words say "seems".
 */
export async function refuses ({ host, root, token, get, ms = ASK_MS }) {
  if (host !== NEW_HOST) return false
  const signal = AbortSignal.timeout(ms)
  try { await get(root + token + '/downloads', { cache: 'no-store', signal }); return false } catch { if (signal.aborted) return false }
  try { await get(root, { mode: 'no-cors', cache: 'no-store', signal }); return true } catch { return false }
}

const LEAD = 'A bridge seems to be running on this computer, but it only answers Mote’s old address. '
/** What to do about it. platform: currentPlatform(). Android's bridge does not update itself. */
export const refusedWords = platform => LEAD + (platform === 'android'
  ? 'Update it to 0.10.1 or newer: download the new bridge in Termux and start it.'
  : 'Update it to 0.10.1 or newer: open jaminb.github.io/mote, then settings, bridge, and press “check for updates”.')
