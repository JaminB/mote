// Has the built app its own updater and the networks' drivers? Without the updater an installed app stays as it is for good, and a
// library built without a driver looks like any other. No dependencies.
//
//   node scripts/app-whole.mjs <folder with the unpacked APK>
//
// Looks for what only that updater has: the names of its classes (android/updater, android/app/src/main), Android's installer, the
// permissions, the note's address and the keys that may sign it, as text of one or of two bytes a letter (Android's manifest). What
// only a driver has (DRIVER) must be in the bridge's library, for every processor: the page's documents may name a network and prove
// nothing. Exits 1 when something is not there.
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { keysOf } from './app-release.mjs'

export const MARKS = [
  'watch/mote/updater/', 'watch/mote/app/Updates', 'watch/mote/app/AndroidPhone', 'watch/mote/app/InstallAnswer', 'android/content/pm/PackageInstaller',
  'REQUEST_INSTALL_PACKAGES', 'UPDATE_PACKAGES_WITHOUT_USER_ACTION', 'MANAGE_UNKNOWN_APP_SOURCES',
  'mote-app.manifest', 'mote-app-manifest', 'app-latest'
]
// what only a network's driver puts into the bridge's library (bridge/src/net/drivers/, test/app-whole.test.js)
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

const LIBRARY = /^lib\/[^/]+\/libmote_bridge_jni\.so$/
const has = (b, m) => b.includes(m) || b.includes(m, 0, 'utf16le')

/** files: [[name, Buffer]] -> [problem]. Without the app's code in it, the folder proves nothing. */
export function problems (files, marks = [...MARKS, ...noteKeys()], driver = DRIVER) {
  if (!files.some(([n, b]) => n.endsWith('.dex') && b.includes('watch/mote/app/MainActivity')) || !files.some(([n]) => n === 'AndroidManifest.xml')) return ['this is not the app, unpacked: nothing is proven']
  const out = marks.filter(m => !files.some(([, b]) => has(b, m))).map(m => `the updater is not all there: "${m}" is in no file`)
  const libraries = files.filter(([n]) => LIBRARY.test(n))
  if (!libraries.length) out.push("the bridge's library is not in it")
  for (const [name, b] of libraries) for (const m of driver) if (!has(b, m)) out.push(`a network's driver is not in ${name}: "${m}"`)
  return out
}

const read = dir => readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
  .map(e => join(e.parentPath, e.name)).map(f => [f.slice(join(dir, '/').length).replaceAll('\\', '/'), readFileSync(f)])

function main ([dir, ...rest]) {
  if (!dir || rest.length || dir.startsWith('-')) { console.error('usage: node scripts/app-whole.mjs <folder>'); return 2 }
  const bad = problems(read(dir))
  for (const p of bad) console.log(`::error::${dir}: ${p}`)
  if (!bad.length) console.log(`${dir}: the updater and the drivers are in it`)
  return bad.length ? 1 : 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
