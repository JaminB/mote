// Does a pull request that brings a network's driver (`bridge/src/net/drivers/<id>/`) leave the layer below it alone? What a driver
// needs and the layer lacks is a fault of the layer, mended for all networks in a pull request of its own. No dependencies.
//
//   node scripts/driver-alone.mjs <base commit>
//
// Beside the new directory only the two lists may change, by exactly the driver's own lines (`own`). Says nothing about files outside
// `bridge/src/net/`, and nothing when no driver is new. Exits 1 when something else changed.
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const NET = 'bridge/src/net/'
export const LISTS = [NET + 'registry.rs', NET + 'drivers/mod.rs']
const driverOf = path => path.match(/^bridge\/src\/net\/drivers\/(?!mod\.rs$)([^/]+?)(?:\/|\.rs$)/)?.[1] // a directory, or a single file

// The lines that a driver may add to each list, once each: how it is made, and its module under the feature that builds it.
const own = id => {
  const features = `(test-drivers|driver-${id})`
  return {
    [LISTS[0]]: [RegExp(`^ {4}"${features}" => super::drivers::${id}::slot\\(\\)\\.await,$`)],
    [LISTS[1]]: [RegExp(`^#\\[cfg\\((any\\(test, feature = "${features}"\\)|feature = "${features}")\\)\\]$`), RegExp(`^pub mod ${id};$`)]
  }
}

// paths: all that changed, lists: { path: [line of the diff, with its + or -] } for LISTS, had: the drivers of the base -> [problem]
export function problems (paths, lists, had) {
  const fresh = [...new Set(paths.map(driverOf))].filter(id => id && !had.includes(id))
  if (!fresh.length) return []
  const out = []
  for (const path of paths.filter(p => p.startsWith(NET) && !fresh.includes(driverOf(p)))) {
    if (!LISTS.includes(path)) { out.push(`${path}: changed beside the new driver ${fresh.join(', ')}`); continue }
    const may = fresh.flatMap(id => own(id)[path])
    for (const l of lists[path] ?? []) {
      const at = l[0] === '+' ? may.findIndex(r => r.test(l.slice(1))) : -1
      if (at < 0) out.push(`${path}: not a new driver's own line: ${l}`)
      else may.splice(at, 1)
    }
  }
  return out
}

// `git diff -U0` of one file -> its changed lines, with + or -
export const changed = diff => diff.split(/\r?\n/).slice(diff.split(/\r?\n/).findIndex(l => l.startsWith('@@'))).filter(l => /^[+-]/.test(l))

function main ([base, ...more]) {
  if (!base || base.startsWith('-') || more.length) { console.error('usage: node scripts/driver-alone.mjs <base commit>'); return 2 }
  const root = fileURLToPath(new URL('..', import.meta.url))
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 })
  const had = git('ls-tree', '-r', '--name-only', base, NET + 'drivers/').split('\n').map(driverOf).filter(Boolean)
  const paths = git('diff', '--name-only', '-z', '--no-renames', base, 'HEAD').split('\0').filter(Boolean)
  const lists = Object.fromEntries(LISTS.map(f => [f, changed(git('diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', base, 'HEAD', '--', f))]))
  const p = problems(paths, lists, had)
  for (const m of p) console.log(`::error::${m}`)
  if (!p.length) console.log('no new driver touches the layer')
  return p.length ? 1 : 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
