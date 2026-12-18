// The installed app: when to offer installing, when to say a new version is ready, and what an app
// launch asks for. Pure, so it is unit-tested; app.js gathers the facts and renders the answers.

export const INSTALL_TEXT = {
  button: 'install',
  title: 'Install Mote as an app',
  ios: 'To install, choose Share, then Add to Home Screen.'
}
export const UPDATE_TEXT = { button: 'updated · reload', title: 'A new version of Mote is ready. Reload to use it.' }

/**
 * Whether the browser can host the service worker at all. On plain http away from loopback (a phone
 * on the LAN) it cannot: the page then behaves exactly as it did before there was one.
 */
export const workerSupported = ({ serviceWorker = false, secure = false } = {}) => !!(serviceWorker && secure)

/**
 * facts: { prompt: the browser offered an install prompt (beforeinstallprompt) and it is unused,
 *          standalone: running as the installed app, installed: appinstalled fired,
 *          dismissed: the visitor turned the prompt down in this visit, platform: currentPlatform() }
 * -> 'button'  a quiet "install" in the header
 *    'ios'     one line on the home screen (Safari has no prompt to offer)
 *    'none'    nothing: never ask twice, never inside the app
 */
export function installOffer ({ prompt = false, standalone = false, installed = false, dismissed = false, platform = null } = {}) {
  if (standalone || installed || dismissed) return 'none'
  if (prompt) return 'button'
  if (platform === 'ios') return 'ios'
  return 'none'
}

/**
 * A new worker took control (sw.min.js activates every new version at once). Nothing reloads by
 * itself: a deploy reaches the page on its next load anyway. The header says so only while nobody
 * is watching, listening or saving: it is hidden again whenever that starts.
 * facts: { hadController, changed: see controllerChanged,
 *          busy: something is playing or being saved }
 * -> 'show' | 'wait' (show it once idle) | 'none'
 */
export function updateNotice ({ hadController = false, changed = false, busy = false } = {}) {
  if (!hadController || !changed) return 'none'
  return busy ? 'wait' : 'show'
}

/**
 * controllerchange fired. In a tab that started without a worker the first one taking control is
 * the first install, not an update: it is recorded quietly, and every later change is an update.
 * state: { hadController, changed } -> the next state (feed it to updateNotice).
 */
export function controllerChanged ({ hadController = false, changed = false } = {}) {
  return hadController ? { hadController: true, changed: true } : { hadController: true, changed }
}

/**
 * What one launchQueue entry asks for. The first entry of a visit repeats the address the page
 * loaded with, which start-up has already handled; later ones come from a launch that focused this
 * window (launch_handler "focus-existing") and must be opened here.
 * params: { targetURL, fileCount }; bootUrl: location.href before start-up rewrote it;
 * first: this is the visit's first entry (only that one can repeat the boot address)
 * -> { files: open the launched .torrent files, url: the address to open or null }
 */
export function launchEntry ({ targetURL = null, fileCount = 0 } = {}, bootUrl = null, first = false) {
  return { files: fileCount > 0, url: targetURL && !(first && targetURL === bootUrl) ? targetURL : null }
}

/**
 * The first visit loads the page before the worker controls it, so the worker never saw those
 * requests. These are the URLs to hand it (it decides which to store; see swpolicy.js warmList).
 * controlled: navigator.serviceWorker.controller existed at load; page: location.href;
 * entries: performance.getEntriesByType('resource')
 */
export function warmUrls ({ controlled = false, page = '', entries = [] } = {}) {
  if (controlled) return []
  return [page, ...entries.map(e => e?.name)].filter(Boolean)
}
