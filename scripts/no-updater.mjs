// Is the desktop bridge's own updater left out of the library in Mote's Android app? Google Play forbids an app code that updates it
// any other way, called or not, and the app's bridge comes with the app. No dependencies.
//
//   node scripts/no-updater.mjs <libmote_bridge_jni.so>...
//
// Looks for what only that updater has: the texts in MARKS (test/no-updater.test.js holds them to bridge/src/update.rs, so none can go
// stale) and the keys in bridge/release-keys.txt. Exits 1 when one is there, or when the file is not the bridge.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const MARKS = ['mote-bridge.manifest', 'mote-bridge-manifest 1', 'releases/latest/download/', 'the archive holds something other than mote-bridge']
export const IS_BRIDGE = 'the app owns this bridge' // what it answers when a page asks it to update: only the bridge says it

export const releaseKeys = () => readFileSync(new URL('../bridge/release-keys.txt', import.meta.url), 'utf8').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'))

// Buffer -> [problem], empty when the updater is not in it
export function problems (b, marks = [...MARKS, ...releaseKeys()]) {
  if (!b.includes(IS_BRIDGE)) return ['this is not the bridge, or its texts cannot be read: nothing is proven']
  return marks.filter(m => b.includes(m)).map(m => `the updater is in it: "${m}"`)
}

function main (files) {
  if (!files.length) { console.error('usage: node scripts/no-updater.mjs <file.so>...'); return 2 }
  let bad = 0
  for (const f of files) {
    const p = problems(readFileSync(f))
    for (const m of p) console.log(`::error::${f}: ${m}`)
    if (p.length) bad = 1
    else console.log(`${f}: no updater`)
  }
  return bad
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
