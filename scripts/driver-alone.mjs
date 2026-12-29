// Does a pull request that brings a network's driver (`bridge/src/net/drivers/<id>/`) leave the layer below it alone? What a driver
// needs and the layer lacks is a fault of the layer, mended for all networks in a pull request of its own. No dependencies.
//
//   node scripts/driver-alone.mjs <base commit>
//
// Beside the new directory only the two lists may change, by lines more: `registry.rs` by one, `drivers/mod.rs` by the module's own two.
// Says nothing about files outside `bridge/src/net/`, and nothing when no driver is new. Exits 1 when something else changed.
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const NET = 'bridge/src/net/'
const LISTS = { [NET + 'registry.rs']: 1, [NET + 'drivers/mod.rs']: 2 }
const driverOf = path => path.match(/^bridge\/src\/net\/drivers\/([^/]+)\//)?.[1]

// changes: [{ path, added, removed }] with numbers of lines, had: the drivers of the base -> [problem]
export function problems (changes, had) {
  const fresh = new Set(changes.map(c => driverOf(c.path)).filter(id => id && !had.includes(id)))
  if (!fresh.size) return []
  const out = []
  for (const { path, added, removed } of changes) {
    if (!path.startsWith(NET) || fresh.has(driverOf(path))) continue
    const most = LISTS[path] * fresh.size
    if (!most) out.push(`${path}: changed beside the new driver ${[...fresh].join(', ')}`)
    else if (removed || !(added <= most)) out.push(`${path}: ${added} lines more and ${removed} fewer; only ${most} more are a driver's own`)
  }
  return out
}

// `git diff --numstat -z --no-renames` -> changes; a file that is no text has no numbers, and is never within a limit
export const parse = text => text.split('\0').filter(Boolean).map(l => {
  const [added, removed, ...path] = l.split('\t')
  return { path: path.join('\t'), added: added === '-' ? NaN : +added, removed: removed === '-' ? NaN : +removed }
})

function main ([base, ...more]) {
  if (!base || base.startsWith('-') || more.length) { console.error('usage: node scripts/driver-alone.mjs <base commit>'); return 2 }
  const root = fileURLToPath(new URL('..', import.meta.url))
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 })
  const had = git('ls-tree', '-d', '--name-only', base, NET + 'drivers/').split('\n').filter(Boolean).map(p => p.split('/').pop())
  const p = problems(parse(git('diff', '--numstat', '-z', '--no-renames', base, 'HEAD')), had)
  for (const m of p) console.log(`::error::${m}`)
  if (!p.length) console.log('no new driver touches the layer')
  return p.length ? 1 : 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
