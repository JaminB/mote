// Holds each released file to its number in a budget file: the bridge's in bridge/size-budget.txt. No dependencies.
//
//   node scripts/bridge-size.mjs <dir with the built files> [--over-warns] [--budget <file>]
//
// Prints one row per file, to the job's summary too when run by GitHub Actions, and exits 1 when a file is
// over its budget, missing, empty or not in the budget file, or when a budget line cannot be read.
// --budget: another budget file, named from the repository's root (the Android app's library: android/size-budget.txt,
// the app itself: android/app-size-budget.txt).
// --over-warns (tag builds): a file over its budget is only a warning, everything else still fails.
import { readFileSync, readdirSync, statSync, appendFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const BUDGET = 'bridge/size-budget.txt'
const fromRoot = p => fileURLToPath(new URL('../' + p, import.meta.url))
export const BUDGET_FILE = fromRoot(BUDGET)

// '<file name> <bytes>' lines -> { budget: Map(name -> bytes), problems: [text] }
export function parseBudget (text) {
  const budget = new Map()
  const problems = []
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim()
    if (!line || line.startsWith('#')) return
    const m = /^(\S+)\s+([1-9]\d{0,11})$/.exec(line)
    if (!m) problems.push(`size-budget.txt line ${i + 1} is not "<file name> <bytes>"`)
    else if (budget.has(m[1])) problems.push(`size-budget.txt line ${i + 1} names ${m[1]} a second time`)
    else budget.set(m[1], Number(m[2]))
  })
  if (!budget.size) problems.push('size-budget.txt names no file')
  return { budget, problems }
}

// budget and sizes: Map(name -> bytes). One row per budgeted file, then one per built file nobody budgeted.
export function compare (budget, sizes) {
  const rows = [...budget].map(([name, max]) => {
    const size = sizes.get(name) || null // an empty file is as good as none
    return { name, max, size, state: !size ? 'missing' : size > max ? 'over' : 'ok' }
  })
  for (const [name, size] of sizes) if (!budget.has(name)) rows.push({ name, max: null, size, state: 'unlisted' })
  return rows
}

const num = n => n === null ? '-' : n.toLocaleString('en-US')
const signed = n => (n > 0 ? '+' : '') + num(n)
export const withSlack = size => Math.ceil(size * 101 / 100)

const RESULT = { ok: 'ok', over: '**over budget**', missing: '**missing**', unlisted: '**not in size-budget.txt**' }

export function table (rows) {
  return ['| File | Bytes | Budget | Difference | Size + 1 % | Result |', '| --- | ---: | ---: | ---: | ---: | --- |',
    ...rows.map(r => `| ${r.name} | ${num(r.size)} | ${num(r.max)} | ${r.size && r.max ? signed(r.size - r.max) : '-'} | ${r.size ? withSlack(r.size) : '-'} | ${RESULT[r.state]} |`)
  ].join('\n')
}

// What to say about the rows that are not ok -> { errors, warnings }
export function verdict (rows, overWarns = false, file = BUDGET) {
  const errors = []
  const warnings = []
  for (const r of rows) {
    if (r.state === 'over') {
      (overWarns ? warnings : errors).push(`${r.name} is ${num(r.size - r.max)} bytes over its budget. Make it smaller, or write ${withSlack(r.size)} in ${file} and give the reason in the pull request.`)
    } else if (r.state === 'missing') errors.push(`${r.name} is in ${file} but was not built (or is empty). Did its build fail, or was it renamed?`)
    else if (r.state === 'unlisted') errors.push(`${r.name} was built but has no line in ${file}.`)
  }
  return { errors, warnings }
}

function sizesIn (dir) {
  const sizes = new Map()
  let names = []
  try { names = readdirSync(dir).sort() } catch { /* nothing was built: every row says missing */ }
  for (const name of names) {
    const s = statSync(join(dir, name))
    if (s.isFile()) sizes.set(name, s.size)
  }
  return sizes
}

function main (args) {
  const rest = [...args]
  const at = rest.indexOf('--budget')
  const [, file = BUDGET] = at < 0 ? [] : rest.splice(at, 2)
  const [dir, flag] = rest
  if (!dir || dir.startsWith('--') || rest.length > 2 || (flag && flag !== '--over-warns') || args.at(-1) === '--budget') {
    console.error('usage: node scripts/bridge-size.mjs <dir> [--over-warns] [--budget <file>]')
    return 2
  }
  const { budget, problems } = parseBudget(readFileSync(fromRoot(file), 'utf8'))
  const rows = compare(budget, sizesIn(dir))
  const { errors, warnings } = verdict(rows, flag === '--over-warns', file)
  const text = table(rows)
  console.log(text)
  for (const w of warnings) console.log('::warning::' + w)
  for (const e of [...problems, ...errors]) console.log('::error::' + e)
  if (process.env.GITHUB_STEP_SUMMARY) {
    const notes = [...problems, ...errors, ...warnings].map(t => `* ${t}\n`).join('')
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Size (${file})\n\n${text}\n\n${notes}`)
  }
  return problems.length || errors.length ? 1 : 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
