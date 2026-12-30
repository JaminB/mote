// Is the desktop bridge's own updater left out of the library in Mote's Android app? The app brings its bridge itself and updates the
// two as one, so a bridge in there that changed itself would be another program than the one the app was signed with. No dependencies.
//
//   node scripts/no-updater.mjs <libmote_bridge_jni.so>...
//   node scripts/no-updater.mjs --must-have <mote-bridge>...
//
// The second way round is for the desktop programs (bridge-release.yml): one released without its updater would be taken by every
// installed bridge, and none of them could ever update again.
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

// Buffer -> [problem], empty when the whole updater is in it: in each half of a program for two kinds of Mac
export function missing (b, marks = [...MARKS, ...releaseKeys()]) {
  const parts = b.length > 8 && b.readUInt32BE(0) === 0xcafebabe ? b.readUInt32BE(4) : 1
  return marks.filter(m => count(b, m) < parts).map(m => `its updater is not whole: "${m}" is there ${count(b, m)} times, not ${parts}`)
}
function count (b, text) {
  let n = 0
  for (let at = b.indexOf(text); at >= 0; at = b.indexOf(text, at + 1)) n++
  return n
}

function main (args) {
  const must = args[0] === '--must-have'
  const files = must ? args.slice(1) : args
  if (!files.length || files.some(f => f.startsWith('-'))) { console.error('usage: node scripts/no-updater.mjs [--must-have] <file>...'); return 2 }
  let bad = 0
  for (const f of files) {
    const p = (must ? missing : problems)(readFileSync(f))
    for (const m of p) console.log(`::error::${f}: ${m}`)
    if (p.length) bad = 1
    else console.log(`${f}: ${must ? 'its updater is in it' : 'no updater'}`)
  }
  return bad
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
