// Holds a built APK to what android/app/src/main/AndroidManifest.xml promises. No dependencies.
//
//   node scripts/android-manifest.mjs <build-tools folder> <file.apk> <github|play> <debug|release> [<certificate's SHA-256> [<version>]]
//
// Reads the manifest out of the APK itself, so a permission or a part that a library brings along is seen too, and exits 1 when:
// it asks for a permission not listed here, exports anything but the one screen, takes anything unlisted from other apps, lets its data be backed up, is a release that
// can be debugged, has the other build's name, or is signed with the wrong key: the public test key (android/debug.keystore.txt)
// belongs to debug builds alone. With a certificate named, a release must have that one and no other; with a version, that one and
// its number for Android, which the note about it repeats. A Play build with an updater in it could be taken off the store.
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { code } from './app-release.mjs'

const OUT_OF_SIGHT = ['FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_MEDIA_PLAYBACK', 'FOREGROUND_SERVICE_DATA_SYNC', 'POST_NOTIFICATIONS', 'WAKE_LOCK'] // WorkService
// for the app's own updater, which Google Play forbids (android/app/src/github)
const UPDATER = ['REQUEST_INSTALL_PACKAGES', 'UPDATE_PACKAGES_WITHOUT_USER_ACTION'].map(p => 'android.permission.' + p)
export const PERMISSIONS = { all: ['INTERNET', ...OUT_OF_SIGHT].map(p => 'android.permission.' + p), github: UPDATER, play: [] }
export const EXPORTED = ['watch.mote.app.MainActivity']
export const IDS = { debug: 'watch.mote.app.debug', release: 'watch.mote.app' }
export const TEST_KEY = 'a425ae5a0d184400ff718069687ffffd319fc5b74c737c5836d0733fb6dbec02' // SHA-256 of the certificate in android/debug.keystore
// Each intent filter as a whole: only these actions, with these categories, addresses and types together. BROWSABLE: a web page can send it.
export const FILTERS = [
  'action MAIN, category LAUNCHER',
  'action VIEW, category BROWSABLE, category DEFAULT, scheme magnet', // Arrivals
  'action VIEW, category DEFAULT, mimeType application/x-bittorrent, mimeType application/x-mote-library, scheme content',
  'action SEND, category DEFAULT, mimeType text/plain'
]
const PARTS = new Set(['activity', 'activity-alias', 'service', 'receiver', 'provider'])

// `aapt2 dump xmltree` text -> [{ name, attrs: { 'android:name' or name: value } }], in the file's order
export function elements (text) {
  const out = []
  for (const line of text.split(/\r?\n/)) {
    const e = /^\s*E: ([\w.:-]+)/.exec(line)
    if (e) { out.push({ name: e[1], attrs: {} }); continue }
    const a = /^\s*A: (?:http:\/\/schemas\.android\.com\/apk\/res\/(android):)?([\w.]+)(?:\(0x[0-9a-f]+\))?=(?:"((?:[^"\\]|\\.)*)"|(\S+))/.exec(line)
    if (a && out.length) out.at(-1).attrs[(a[1] ? 'android:' : '') + a[2]] = a[3] ?? a[4]
  }
  return out
}

// -> each intent filter in one line, its parts in the order of the alphabet
function filters (els) {
  const out = []
  let f = null
  for (const e of els) {
    if (e.name === 'intent-filter') out.push(f = Object.entries(e.attrs).map(([k, v]) => `${k} ${v}`))
    else if (!['action', 'category', 'data'].includes(e.name)) f = null
    else for (const [k, v] of Object.entries(e.attrs)) (f ?? (out.push(f = ['no filter']), f)).push(e.name === 'data' ? `${k.replace('android:', '')} ${v}` : `${e.name} ${v.replace(/^android\.intent\.(action|category)\./, '')}`)
  }
  return out.map(f => f.sort().join(', '))
}

// -> [what is wrong, in words]; empty: all as promised
export function problems (tree, channel, build) {
  const els = elements(tree)
  const app = els.filter(e => e.name === 'application')
  if (app.length !== 1 || !Object.hasOwn(PERMISSIONS, channel) || channel === 'all') return ['not a manifest this script can read']
  const out = []
  const allowed = [...PERMISSIONS.all, ...PERMISSIONS[channel]]
  const id = els.find(e => e.name === 'manifest')?.attrs.package
  if (id !== IDS[build]) out.push(`is called ${id}, not ${IDS[build]}`)
  for (const e of els.filter(e => e.name.startsWith('uses-permission'))) {
    const p = e.attrs['android:name']
    if (!allowed.includes(p)) out.push(`asks for ${p}`)
  }
  for (const e of els.filter(e => PARTS.has(e.name))) {
    if (e.attrs['android:exported'] !== 'false' && !EXPORTED.includes(e.attrs['android:name'])) out.push(`exports the ${e.name} ${e.attrs['android:name']}`)
  }
  for (const f of filters(els)) if (!FILTERS.includes(f)) out.push(`takes from other apps: ${f}`)
  const a = app[0].attrs
  if (a['android:allowBackup'] !== 'false') out.push('lets its data be backed up')
  for (const k of ['dataExtractionRules', 'networkSecurityConfig']) if (!a['android:' + k]) out.push(`has no ${k}`)
  if (a['android:usesCleartextTraffic'] === 'true') out.push('allows plain http everywhere')
  if (build !== 'debug' && a['android:debuggable'] === 'true') out.push('can be debugged')
  return out
}

// -> [what is wrong with the version, in words]
export function versions (tree, version) {
  const a = elements(tree).find(e => e.name === 'manifest')?.attrs ?? {}
  const [name, number] = [a['android:versionName'], Number(a['android:versionCode'])]
  return code(version) && name === version && number === code(version) ? [] : [`is version ${name} (${number}), not ${version} (${code(version)})`]
}

// `apksigner verify --print-certs` text -> [what is wrong with the key, in words]
export function signature (text, build, cert) {
  const keys = new Set([...text.matchAll(/certificate SHA-256 digest: ([0-9a-f]{64})/g)].map(m => m[1]))
  if (!keys.size) return ['is not signed']
  if (build === 'debug') return keys.size === 1 && keys.has(TEST_KEY) ? [] : ['is not signed with the test key alone']
  if (keys.has(TEST_KEY)) return ['is a release signed with the public test key']
  return cert !== undefined && !(keys.size === 1 && keys.has(cert)) ? ['is not signed with the key named for it alone'] : []
}

function main ([tools, apk, channel, build, cert, version, ...rest]) {
  if (!build || rest.length || (cert !== undefined && !/^[0-9a-f]{64}$/.test(cert)) || !['github', 'play'].includes(channel) || !['debug', 'release'].includes(build)) {
    console.error('usage: node scripts/android-manifest.mjs <build-tools folder> <file.apk> <github|play> <debug|release> [<certificate SHA-256> [<version>]]')
    return 2
  }
  const run = (tool, ...args) => execFileSync(join(tools, tool), args, { encoding: 'utf8' })
  const tree = run('aapt2', 'dump', 'xmltree', '--file', 'AndroidManifest.xml', apk)
  const found = [
    ...problems(tree, channel, build),
    ...(version === undefined ? [] : versions(tree, version)),
    ...signature(run('apksigner', 'verify', '--print-certs', apk), build, cert)
  ]
  for (const p of found) console.log(`::error::${apk} ${p} (scripts/android-manifest.mjs)`)
  if (!found.length) console.log(`${apk}: name, key, permissions, exported parts and backup as promised`)
  return found.length ? 1 : 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
