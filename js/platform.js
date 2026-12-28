// Which bridge build fits this device, and how to install it.
//
// The bridge is a native program, so the page has to offer the right file. Detection is a hint only:
// the dialog always lists every build, because user-agent strings lie (Chrome reports "Linux x86_64"
// on ARM, an iPad reports itself as a Mac).

const REPO = 'https://github.com/JaminB/mote'
export const RELEASES = REPO + '/releases/latest/download/'
// Shown next to every download: people should be able to read what they are asked to run.
export const SOURCE = { repo: REPO, bridge: REPO + '/tree/main/bridge', releases: REPO + '/releases/latest' }

const unix = file => `curl -LO ${RELEASES}${file}\ntar xzf ${file}\n./mote-bridge`

// Desktop builds install themselves for the user on their first run (bridge/src/install.rs) and start at
// login; quit or stop them from the bridge page. Android (Termux) runs where it is.
const INSTALLS = 'It installs itself for this user and starts at login. Turn that off under bridge.'
export const installs = id => !!BUILDS[id]?.steps.some(s => s.text === INSTALLS)

/** id -> { label, file, steps: [{ text, code?, got? }], notes: [] }. got: the step's words once the file is on its way. Order is the order shown under "other systems". */
export const BUILDS = {
  windows: {
    label: 'Windows',
    file: 'mote-bridge-windows-x64.exe',
    steps: [
      { text: 'Download the program and run it.', got: 'Run the program once it has downloaded.' },
      { text: 'Windows may warn that the publisher is unknown, because the file is not code-signed. Choose "More info", then "Run anyway".' },
      { text: 'A browser tab opens and pairs with the bridge.' },
      { text: 'It installs itself for this user and starts at login. Turn that off under bridge.' }
    ],
    notes: []
  },
  macos: {
    label: 'macOS',
    file: 'mote-bridge-macos.tar.gz',
    steps: [
      { text: 'Open Terminal and paste:', code: unix('mote-bridge-macos.tar.gz') },
      { text: 'A browser tab opens and pairs with the bridge.' },
      { text: 'It installs itself for this user and starts at login. Turn that off under bridge.' }
    ],
    notes: [
      'One file for both Apple silicon and Intel Macs.',
      'If you download with the browser instead, macOS blocks the file because it is not notarised. Clear that with: xattr -d com.apple.quarantine mote-bridge'
    ]
  },
  'linux-x64': {
    label: 'Linux (x86-64)',
    file: 'mote-bridge-linux-x64.tar.gz',
    steps: [
      { text: 'Open a terminal and paste:', code: unix('mote-bridge-linux-x64.tar.gz') },
      { text: 'A browser tab opens and pairs with the bridge.' },
      { text: 'It installs itself for this user and starts at login. Turn that off under bridge.' }
    ],
    notes: ['Statically linked: no packages to install, any distribution.']
  },
  'linux-arm64': {
    label: 'Linux (ARM64)',
    file: 'mote-bridge-linux-arm64.tar.gz',
    steps: [
      { text: 'Open a terminal and paste:', code: unix('mote-bridge-linux-arm64.tar.gz') },
      { text: 'A browser tab opens and pairs with the bridge.' },
      { text: 'It installs itself for this user and starts at login. Turn that off under bridge.' }
    ],
    notes: ['Statically linked: no packages to install. For 64-bit ARM boards and laptops, such as a Raspberry Pi 4 or 5 with a 64-bit system.']
  },
  android: {
    label: 'Android',
    file: 'mote-bridge-android-arm64.tar.gz',
    steps: [
      { text: 'Install the Termux app from F-Droid or its GitHub releases. The Play Store edition is restricted and may not run downloaded programs.' },
      { text: 'Open Termux and paste:', code: `pkg install -y curl termux-tools\ntermux-wake-lock\n${unix('mote-bridge-android-arm64.tar.gz')}` },
      { text: 'Your browser opens and pairs with the bridge. If it does not, open the link the bridge prints.' },
      { text: 'Leave Termux running in the background. To stop the bridge, return to Termux and press Ctrl+C.' }
    ],
    notes: [
      'For 64-bit ARM phones and tablets (nearly all of them since 2017).',
      'Trackers with https addresses are not used on Android; other trackers and DHT are.'
    ]
  }
}

/**
 * Best guess at the build for this device.
 * env: { ua, maxTouchPoints, arch } where arch is navigator.userAgentData's "architecture" hint if known.
 * -> a key of BUILDS, 'ios' (no bridge can exist there), or null (unknown: show the whole list).
 */
export function detectPlatform ({ ua = '', maxTouchPoints = 0, arch = '' } = {}) {
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios'
  if (/Android/i.test(ua)) return 'android'
  if (/Windows/i.test(ua)) return 'windows'
  if (/Macintosh|Mac OS X/i.test(ua)) return maxTouchPoints > 1 ? 'ios' : 'macos' // iPadOS asks for desktop sites as a Mac
  if (/Linux|X11|CrOS/i.test(ua)) {
    if (arch) return /arm/i.test(arch) ? 'linux-arm64' : 'linux-x64'
    return /aarch64|arm64|armv8/i.test(ua) ? 'linux-arm64' : 'linux-x64'
  }
  return null
}

/** Reads the current browser. The architecture hint is asynchronous and Chromium-only; absent elsewhere. */
export async function currentPlatform (nav = globalThis.navigator) {
  let arch = ''
  try { arch = (await nav?.userAgentData?.getHighEntropyValues?.(['architecture']))?.architecture || '' } catch { /* hint refused */ }
  return detectPlatform({ ua: nav?.userAgent, maxTouchPoints: nav?.maxTouchPoints, arch })
}

export const downloadUrl = id => RELEASES + BUILDS[id].file

/**
 * What the bridge dialog says for one build. got: a press on the front page's button has just started the download.
 * -> { said, download: { text, button }, steps }: said: a line before the download, or ''; button: else a quiet link.
 */
export function guideFor (id, got = false) {
  const { steps } = BUILDS[id]
  if (id !== 'windows') return { said: '', download: { text: 'download the file instead', button: false }, steps }
  if (!got) return { said: '', download: { text: 'download', button: true }, steps }
  return { said: 'Your download should start now.', download: { text: 'download again', button: false }, steps: steps.map(s => s.got ? { ...s, text: s.got } : s) }
}
