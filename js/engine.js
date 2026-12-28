// Thin wrapper around WebTorrent: one client, a service-worker stream server,
// and torrents that are added "deselected" so NOTHING downloads until the user
// streams or saves a file. In-page, pieces land in the browser's private OPFS (temporary,
// wiped on next load / when the torrent is destroyed). Through the bridge they land in its cache
// on disk, which closing a torrent here never deletes.
import WebTorrent from '../vendor/webtorrent.min.js'
import { DEFAULT_WS_TRACKERS } from './codec.js'
import * as bridge from './bridge.js'
import { HOST, HOST_TEXT } from './host.js'

// 'bridge' = local Rust bridge (real TCP/UDP/DHT peers); 'webtorrent' = in-page WebRTC-only fallback
export let mode = 'webtorrent'
export async function init (ms, may) { // -> this probe reached a bridge
  const found = await bridge.probe(ms, may)
  if (found) mode = 'bridge'
  return found
}
export const pair = bridge.pair
export const forgetBridge = () => { bridge.forgetPairing(); mode = 'webtorrent' }

let clientP = null

export function supported () {
  if (mode === 'bridge') return true
  if (HOST) return false // the Android app has no service worker, and its own bridge
  return 'serviceWorker' in navigator && window.isSecureContext && 'RTCPeerConnection' in window
}

// sw.js is the one worker for the scope: WebTorrent's stream server (sw.min.js, imported) plus the
// offline app shell. app.js registers it at start-up; WebTorrent asks again here and gets the same
// registration. updateViaCache 'none': the browser checks sw.js and the scripts it imports against
// the server, not the HTTP cache, so a deploy replaces the worker on the next load.
let regP = null
export function registerWorker () {
  regP ||= navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' })
  regP.catch(() => { regP = null })
  return regP
}

export function getClient () {
  if (clientP) return clientP
  clientP = (async () => {
    if (HOST) throw new Error(HOST_TEXT.silent)
    if (!supported()) throw new Error('This page must be served over https:// (or localhost) in a browser with WebRTC and service workers.')
    const reg = await registerWorker()
    await navigator.serviceWorker.ready
    if (!navigator.serviceWorker.controller) {
      // first visit: wait for the worker to claim this page so stream URLs resolve
      await new Promise(resolve => {
        navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true })
        setTimeout(resolve, 1500)
      })
    }
    const client = new WebTorrent({ maxConns: 55 })
    client.on('error', err => console.error('[webtorrent]', err))
    client.createServer({ controller: reg })
    return client
  })()
  clientP.catch(() => { clientP = null })
  return clientP
}

// WebTorrent tells its worker once per page load that this browser cancels streams properly. The browser
// stops an idle worker and starts it again at will, and a deploy replaces it: the new one has forgotten, and
// then drops every stream that is not read for 5 s, which is what a player with a full buffer looks like.
// Playback then stops for good where the buffer ends. So tell it again before each stream, and when it changes.
export async function readyToStream () {
  if (mode === 'bridge' || !clientP || !navigator.serviceWorker?.controller) return
  const told = fetch(new URL('webtorrent/cancel/', (await registerWorker()).scope)).then(r => r.body?.cancel())
  await Promise.race([told.catch(() => {}), new Promise(resolve => setTimeout(resolve, 1000))])
}
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('controllerchange', () => { readyToStream().catch(() => {}) })

const opts = extra => ({
  announce: DEFAULT_WS_TRACKERS,
  deselect: true,
  destroyStoreOnDestroy: true,
  ...extra
})

// source: magnet URI string | Uint8Array (.torrent bytes)
export async function add (source, extra) {
  if (mode === 'bridge') return bridge.add(source, { bg: !!extra?.bg })
  const client = await getClient()
  return new Promise((resolve, reject) => {
    let t
    try { t = client.add(source, opts(extra)) } catch (e) { return reject(e) }
    t.once('error', reject)
    if (t.infoHash) resolve(t)
    else { t.once('infoHash', () => resolve(t)); t.once('metadata', () => resolve(t)) }
  })
}

export async function find (hash) {
  if (mode === 'bridge') return bridge.find(hash)
  const client = await getClient()
  return (await client.get(hash)) || null
}

// Will this torrent object still get the engine's updates (peers, progress, its metadata)?
export const tracks = t => mode === 'bridge' ? bridge.tracks(t) : !!t && !t.destroyed

// Bridge only: the cache on disk (warm, keep, drop, forget). Callers check mode === 'bridge' first.
export { info as bridgeInfo, saveSettings as saveBridgeSettings, restart as restartBridge, quit as quitBridge, update as updateBridge, rotatePairing, viewing, release as releaseViewing } from './bridge.js'
export { health } from './bridge.js'
export { addTrackers, details as fetchDetails, state as cacheState, have as cacheHave, setMode, dropCache, forget as forgetTorrent, deleteKept, live as liveStats } from './bridge.js'
export { remotes, share, nearby, onAsk, onNew } from './bridge.js'
export { settle, touch, busyWhen, putAway, comeBack, paired, refuses } from './bridge.js'
export { onDownloads, downloads, pauseDownload, resumeDownload, stopAll as stopAllDownloads, resumeAll as resumeAllDownloads } from './bridge.js'

// Lets go of a torrent in this page. Through the bridge this deletes nothing.
export function destroy (torrent) {
  return new Promise(resolve => {
    if (mode === 'bridge') return torrent.destroy({}, resolve)
    try { torrent.destroy({ destroyStore: true }, resolve) } catch { resolve() }
  })
}

export async function all () {
  if (mode === 'bridge') return []
  return (await getClient()).torrents
}
