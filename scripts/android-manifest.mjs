// Holds a built APK to what android/app/src/main/AndroidManifest.xml promises. No dependencies.
//
//   node scripts/android-manifest.mjs <aapt2> <file.apk> <github|play> <debug|release>
//
// Reads the manifest out of the APK itself, so a permission or a part that a library brings along is seen too, and exits 1 when:
// it asks for a permission not listed here, exports anything but the one screen, lets its data be backed up, or is a
// release that can be debugged. A Play build with an updater in it could be taken off the store.
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const OUT_OF_SIGHT = ['FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_MEDIA_PLAYBACK', 'FOREGROUND_SERVICE_DATA_SYNC', 'POST_NOTIFICATIONS', 'WAKE_LOCK'] // WorkService
export const PERMISSIONS = { all: ['INTERNET', ...OUT_OF_SIGHT].map(p => 'android.permission.' + p), github: [], play: [] }
export const EXPORTED = ['watch.mote.app.MainActivity']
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

// -> [what is wrong, in words]; empty: all as promised
export function problems (tree, channel, build) {
  const els = elements(tree)
  const app = els.filter(e => e.name === 'application')
  if (app.length !== 1 || !Object.hasOwn(PERMISSIONS, channel) || channel === 'all') return ['not a manifest this script can read']
  const out = []
  const allowed = [...PERMISSIONS.all, ...PERMISSIONS[channel]]
  for (const e of els.filter(e => e.name.startsWith('uses-permission'))) {
    const p = e.attrs['android:name']
    if (!allowed.includes(p)) out.push(`asks for ${p}`)
  }
  for (const e of els.filter(e => PARTS.has(e.name))) {
    if (e.attrs['android:exported'] !== 'false' && !EXPORTED.includes(e.attrs['android:name'])) out.push(`exports the ${e.name} ${e.attrs['android:name']}`)
  }
  const a = app[0].attrs
  if (a['android:allowBackup'] !== 'false') out.push('lets its data be backed up')
  for (const k of ['dataExtractionRules', 'networkSecurityConfig']) if (!a['android:' + k]) out.push(`has no ${k}`)
  if (a['android:usesCleartextTraffic'] === 'true') out.push('allows plain http everywhere')
  if (build !== 'debug' && a['android:debuggable'] === 'true') out.push('can be debugged')
  return out
}

function main ([aapt2, apk, channel, build, ...rest]) {
  if (!build || rest.length || !['github', 'play'].includes(channel) || !['debug', 'release'].includes(build)) {
    console.error('usage: node scripts/android-manifest.mjs <aapt2> <file.apk> <github|play> <debug|release>')
    return 2
  }
  const found = problems(execFileSync(aapt2, ['dump', 'xmltree', '--file', 'AndroidManifest.xml', apk], { encoding: 'utf8' }), channel, build)
  for (const p of found) console.log(`::error::${apk} ${p} (scripts/android-manifest.mjs)`)
  if (!found.length) console.log(`${apk}: permissions, exported parts and backup as promised`)
  return found.length ? 1 : 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
