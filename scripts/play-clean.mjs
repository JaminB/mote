// Are the app's own updater and the networks' drivers left out of the Google Play version? Play forbids an app code that updates it any
// other way, called or not, and that version has no network beside torrents. No dependencies.
//
//   node scripts/play-clean.mjs <folder with the unpacked APK>
//   node scripts/play-clean.mjs --must-have <folder with the unpacked APK>
//
// Looks for what only a driver has (DRIVER) in every file but the page's documents, which may name a network and are in both apps.
// Looks through every file for what only that updater has: the names of its classes (android/updater, android/app/src/github), Android's
// installer, the permissions, the note's address and the keys that may sign it, as text of one or of two bytes a letter (Android's
// manifest). The second way round is for the app from GitHub: found there, the first way proves something. Exits 1 when it is not as asked.
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { keysOf } from './app-release.mjs'

export const MARKS = [
  'watch/mote/updater/', 'watch/mote/app/Updates', 'watch/mote/app/AndroidPhone', 'watch/mote/app/InstallAnswer', 'android/content/pm/PackageInstaller',
  'REQUEST_INSTALL_PACKAGES', 'UPDATE_PACKAGES_WITHOUT_USER_ACTION', 'MANAGE_UNKNOWN_APP_SOURCES',
  'mote-app.manifest', 'mote-app-manifest', 'app-latest'
]
// what only a network's driver puts into the bridge's library (bridge/src/net/drivers/, test/play-clean.test.js)
export const DRIVER = driverMarks()
// out of each driver's own facts, so that nothing here names a network: its server, its rules' page and its name
function driverMarks () {
  const at = new URL('../bridge/src/net/drivers/', import.meta.url)
  const dirs = readdirSync(at, { withFileTypes: true }).filter(e => e.isDirectory() && !['example', 'shelf'].includes(e.name))
  return dirs.flatMap(d => {
    const code = readFileSync(new URL(d.name + '/mod.rs', at), 'utf8')
    return [/const HOST: &str = "([^"]+)"/, /rules: Some\("([^"]+)"\)/, /\bname: "([^"]+)"/].map(r => r.exec(code)?.[1] ?? '')
  })
}
export const noteKeys = () => keysOf(readFileSync(new URL('../android/release-keys.txt', import.meta.url), 'utf8'))

// files: [[name, Buffer]] -> [[mark, name of a file that has it]]
export function found (files, marks = [...MARKS, ...DRIVER, ...noteKeys()]) {
  const out = []
  for (const m of marks) {
    for (const [name, b] of files) {
      if (DRIVER.includes(m) && name.startsWith('assets/www/docs/')) continue
      if (b.includes(m) || b.includes(m, 0, 'utf16le')) out.push([m, name])
    }
  }
  return out
}

/** -> [problem]. Without the app's code in it, the folder proves nothing. */
export function problems (files, must = false, marks = [...MARKS, ...DRIVER, ...noteKeys()]) {
  if (!files.some(([n, b]) => n.endsWith('.dex') && b.includes('watch/mote/app/MainActivity')) || !files.some(([n]) => n === 'AndroidManifest.xml')) return ['this is not the app, unpacked: nothing is proven']
  const there = found(files, marks)
  if (!must) return there.map(([m, name]) => `${DRIVER.includes(m) ? "a network's driver" : 'the updater'} is in it: "${m}" in ${name}`)
  return marks.filter(m => !there.some(([x]) => x === m)).map(m => `"${m}" is not in it: looking for it proves nothing`)
}

const read = dir => readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
  .map(e => join(e.parentPath, e.name)).map(f => [f.slice(join(dir, '/').length).replaceAll('\\', '/'), readFileSync(f)])

function main (args) {
  const must = args[0] === '--must-have'
  const [dir, ...rest] = must ? args.slice(1) : args
  if (!dir || rest.length || dir.startsWith('-')) { console.error('usage: node scripts/play-clean.mjs [--must-have] <folder>'); return 2 }
  const bad = problems(read(dir), must)
  for (const p of bad) console.log(`::error::${dir}: ${p}`)
  if (!bad.length) console.log(`${dir}: ${must ? 'the updater and the drivers are in it' : 'no updater, no driver'}`)
  return bad.length ? 1 : 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
