// scripts/bridge-size.mjs: the size budget of the released bridge files, and that the budget, the workflow
// and the page's download links name the same files.
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, truncateSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import './intl.js'
import { parseBudget, compare, verdict, table, withSlack, BUDGET_FILE } from '../scripts/bridge-size.mjs'

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const real = parseBudget(readFileSync(BUDGET_FILE, 'utf8'))
const states = rows => rows.map(r => r.state)

describe('parseBudget', () => {
  it('reads names and bytes, and skips comments and blank lines', () => {
    const r = parseBudget('# why\n\na.exe 100\r\nb.tar.gz   2000\n')
    expect([...r.budget]).toEqual([['a.exe', 100], ['b.tar.gz', 2000]])
    expect(r.problems).toEqual([])
  })
  it('says which line it cannot read, and keeps the others', () => {
    const r = parseBudget('a 1\nb\nc 1.5\nd -4\ne 0\nf 1 2\na 9')
    expect([...r.budget]).toEqual([['a', 1]])
    expect(r.problems.map(p => /line (\d)/.exec(p)[1])).toEqual(['2', '3', '4', '5', '6', '7'])
  })
  it('refuses a file that names nothing', () => {
    expect(parseBudget('# only words\n').problems).toHaveLength(1)
  })
})

describe('compare and verdict', () => {
  const budget = new Map([['a', 100], ['b', 100], ['c', 100], ['d', 100]])
  const rows = compare(budget, new Map([['a', 100], ['b', 101], ['d', 0], ['new', 5]]))

  it('gives every file a row: at the budget is ok, one byte more is over, an absent or empty one is missing', () => {
    expect(rows.map(r => r.name)).toEqual(['a', 'b', 'c', 'd', 'new'])
    expect(states(rows)).toEqual(['ok', 'over', 'missing', 'missing', 'unlisted'])
  })
  it('fails all but the ok ones, and names the number that would be allowed', () => {
    const v = verdict(rows)
    expect(v.errors).toHaveLength(4)
    expect(v.warnings).toEqual([])
    expect(v.errors[0]).toContain(`write ${withSlack(101)} in`)
  })
  it('only warns about size on a tag; a missing or unknown file still fails', () => {
    const v = verdict(rows, true)
    expect(v.warnings).toHaveLength(1)
    expect(v.errors).toHaveLength(3)
  })
  it('prints size, budget, difference and result', () => {
    const lines = table(rows).split('\n').slice(2)
    expect(lines[0]).toBe('| a | 100 | 100 | 0 | 101 | ok |')
    expect(lines[1]).toBe('| b | 101 | 100 | +1 | 103 | **over budget** |')
    expect(lines[2]).toBe('| c | - | 100 | - | - | **missing** |')
    expect(lines[4]).toBe('| new | 5 | - | - | 6 | **not in size-budget.txt** |')
  })
})

describe('the real budget', () => {
  const workflow = read('.github/workflows/bridge-release.yml')
  const names = [...real.budget.keys()].sort()

  it('names exactly the files the workflow builds and the page links to', () => {
    expect(real.problems).toEqual([])
    expect([...workflow.matchAll(/\bout: (mote-bridge-[\w.-]+)/g)].map(m => m[1]).sort()).toEqual(names)
    expect([...read('js/platform.js').matchAll(/file: '([^']+)'/g)].map(m => m[1]).sort()).toEqual(names)
  })
  it('does not hold back a release: publishing waits for the builds, the virus scan and the unpacking only', () => {
    const release = workflow.slice(workflow.indexOf('\n  release:'))
    expect(/^ {4}needs: (.*)$/m.exec(release)[1]).toBe('[build, defender, archives]')
  })
})

// Starting a program is the slow part, seconds each on a busy PC, and nothing here can make it faster.
describe('run as a program', { timeout: 60_000 }, () => {
  const scratch = mkdtempSync(join(tmpdir(), 'mote-bridge-size-'))
  afterAll(() => rmSync(scratch, { recursive: true, force: true }))
  const tool = fileURLToPath(new URL('../scripts/bridge-size.mjs', import.meta.url))
  let n = 0
  // files at their budget, changed by `change` (name -> bytes, null for not built)
  function run (change = {}, ...flags) {
    const dir = join(scratch, 'out' + n++)
    const summary = dir + '.md'
    mkdirSync(dir)
    for (const [name, size] of Object.entries({ ...Object.fromEntries(real.budget), ...change })) {
      if (size === null) continue
      writeFileSync(join(dir, name), '')
      truncateSync(join(dir, name), size)
    }
    const r = spawnSync(process.execPath, [tool, dir, ...flags], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: summary } })
    const rows = readFileSync(summary, 'utf8').split('\n').filter(l => l.startsWith('| mote-bridge-'))
    return { code: r.status, out: r.stdout, rows }
  }
  const linux = 'mote-bridge-linux-x64.tar.gz'
  const over = { [linux]: real.budget.get(linux) + 1 }

  it('passes when every file fits', () => {
    const r = run()
    expect(r.code).toBe(0)
    expect(r.rows).toHaveLength(5)
  })
  it('fails when one is over, and still shows all five rows', () => {
    const r = run(over)
    expect(r.code).toBe(1)
    expect(r.rows).toHaveLength(5)
    expect(r.out).toContain('::error::' + linux)
  })
  it('passes with a warning on a tag', () => {
    const r = run(over, '--over-warns')
    expect(r.code).toBe(0)
    expect(r.out).toContain('::warning::' + linux)
  })
  it('fails on a renamed file, on a tag too', () => {
    const r = run({ [linux]: null, 'mote-bridge-linux.tar.gz': 10 }, '--over-warns')
    expect(r.code).toBe(1)
    expect(r.rows).toHaveLength(6)
  })
  it('shows five missing rows when nothing was built', () => {
    const r = spawnSync(process.execPath, [tool, join(scratch, 'none')], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } })
    expect(r.status).toBe(1)
    expect(r.stdout.match(/\*\*missing\*\*/g)).toHaveLength(5)
  })
  it('reads another budget when told to', () => {
    const r = spawnSync(process.execPath, [tool, join(scratch, 'none'), '--budget', 'android/size-budget.txt'], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } })
    expect(r.status).toBe(1)
    expect(r.stdout.match(/\*\*missing\*\*/g)).toHaveLength(4)
    expect(r.stdout).toContain('is in android/size-budget.txt but')
    expect(spawnSync(process.execPath, [tool, scratch, '--budget']).status).toBe(2)
  })
  it('the app\'s library is in no budget and no manifest of the desktop bridge', () => {
    // a bridge refuses a manifest that names a file it does not know (update.rs, parse_manifest)
    expect([...real.budget.keys()].filter(n => n.includes('jni'))).toEqual([])
    // the workflow names it once: a change to its Cargo.toml, a part of the bridge's workspace, starts a build
    const parts = read('.github/workflows/bridge-release.yml').split("'android/bridge-jni/Cargo.toml', ")
    expect(parts).toHaveLength(2)
    expect(parts[0]).toMatch(/pull_request:\s+paths: \['bridge\/\*\*', $/)
    expect(parts.join('')).not.toMatch(/jni/)
    const app = parseBudget(read('android/size-budget.txt'))
    expect(app.problems).toEqual([])
    const abis = ['arm64-v8a', 'x86_64'] // of the app from GitHub, then of the one in the Play Store
    expect([...app.budget.keys()]).toEqual(['', 'play-'].flatMap(p => abis.map(a => `libmote_bridge_jni-${p}${a}.so`)))
  })
  it('the app has a budget of its own, for the two files that its workflow builds', () => {
    const app = parseBudget(read('android/app-size-budget.txt'))
    expect(app.problems).toEqual([])
    expect([...app.budget.keys()]).toEqual(['mote-github.apk', 'mote-play.apk'])
    const workflow = read('.github/workflows/android.yml')
    expect(workflow).toContain('for c in github play; do cp "android/app/build/outputs/apk/$c/release/app-$c-release-unsigned.apk" "sizes/mote-$c.apk"; done')
    expect(workflow).toContain('node scripts/bridge-size.mjs sizes --budget android/app-size-budget.txt')
  })
  it('refuses a flag it does not know', () => {
    expect(spawnSync(process.execPath, [tool, scratch, '--warn']).status).toBe(2)
  })
})
