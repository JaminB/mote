// Plugin author tooling (PLUGINS.md, SOURCES.md). No dependencies: it runs the page's own checks and
// the page's own source interpreter.
//
//   node scripts/plugin.mjs validate [dir ...]   check plugin directories; with none, this repository:
//                                                 mote-plugins.json and every plugin it lists, read the
//                                                 way the page reads a repository. Source definitions are
//                                                 checked by the page's validator and every fixture in
//                                                 <dir>/fixtures/*.json is run (each definition needs one).
//                                                 Of a picture it says which layers follow the sound at once.
//   node scripts/plugin.mjs pack <dir> [out.zip] check a plugin directory and write its package
//   node scripts/plugin.mjs dry-run <dir> <fixture.json>
//                                                 run one fixture and print the requests and the standard
//                                                 fields extracted (no network)
//   node scripts/plugin.mjs dry-run <dir> <source> search <words> --response <file> [--kind k]
//   node scripts/plugin.mjs dry-run <dir> <source> list <id> --response <file>
//                                                 run a definition against one saved answer (no network)
//   node scripts/plugin.mjs live <dir> <source> search <words> | list <id> [--kind k] [--detail] [--save <name>]
//                                                 ask the real site (for people, never in CI), print the
//                                                 fields; --save writes a fixture of what it saw
//
// A package holds plugin.json and exactly the files it lists; nothing else in the directory (tests,
// fixtures, notes) is packed. Zips are written the way the bridge's plugin store accepts them (entries
// in order, no data descriptors, no archive comment), and read back with the page's reader before saving.
import { readFile, writeFile, readdir, stat, mkdir, lstat, realpath } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join, resolve, basename, relative, sep } from 'node:path'
import { readZip } from '../js/plugin-zip.js'
import { fromZip } from '../js/plugin-package.js'
import { API_LEVEL, newNameProblems, unmarkedKeys } from '../js/plugin-manifest.js'
import { pacesOf } from '../js/visual-scene.js'
import { listRepo, assemble, INDEX_FILE } from '../js/plugin-repo.js'
import { checkFixture, runFixture } from '../js/source-fixture.js'
import { createSource } from '../js/source-run.js'
import { checkRequest, send } from '../js/plugin-net.js'
import { plainFileIn, plainDirIn } from '../js/plugin-paths.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(process.env.MOTE_PLUGINS_REPO || root) // validate a plugin repository other than this one

// Read a file only when it is a regular file inside `inside`, reached through no symbolic link (a pull
// request could otherwise point one at a file elsewhere and have it packed or printed: plugin-paths.js).
async function readPlain (inside, path) {
  const why = await plainFileIn(resolve(inside), resolve(path), { lstat, realpath, sep })
  if (why) throw new Error(`${relative(resolve(inside), resolve(path)) || basename(path)}: not read, ${why}`)
  return readFile(path)
}
async function listPlain (inside, path) {
  const why = await plainDirIn(resolve(inside), resolve(path), { lstat, realpath, sep })
  if (why) throw new Error(`${relative(resolve(inside), resolve(path)) || basename(path)}: not read, ${why}`)
  return readdir(path)
}

// The page's repository reader, pointed at the disk: base is a directory URL; nothing outside `inside`.
const diskFetcher = inside => async (url, max) => {
  const path = fileURLToPath(url)
  const bytes = new Uint8Array(await readPlain(inside, path))
  if (bytes.length > max) throw new Error(`${basename(path)} is too large`)
  return bytes
}
const dirRepo = dir => {
  const base = pathToFileURL(resolve(dir)).href.replace(/\/?$/, '/')
  return { kind: 'web', address: base, base, ref: null, commitUrl: null }
}

// One plugin directory -> its checked package (assembled exactly as from a repository, then the zip
// written and read back as an uploaded zip would be).
async function packageOf (dir) {
  const manifest = JSON.parse(await readPlain(dir, join(dir, 'plugin.json')).then(b => b.toString('utf8')))
  const parent = resolve(dir, '..')
  // the name is one path segment of a file: URL: encoded, so # and % are not read as a fragment or an escape
  const r = await assemble(dirRepo(parent), { id: manifest.id, path: encodeURIComponent(basename(resolve(dir))) }, diskFetcher(dir))
  if (!r.ok) return r
  await readZip(r.pkg.zip) // throws if the writer ever produced something the reader refuses
  const again = await fromZip(r.pkg.zip)
  if (!again.ok) return again
  return again
}

// A file under the plugin's fixtures/, never outside it; checked from the plugin directory down, so a
// fixtures/ that is itself a link is refused too.
const fixtureReader = dir => async file => {
  const base = resolve(dir, 'fixtures')
  const path = resolve(base, file)
  if (!path.startsWith(base + sep)) throw new Error(`${file} is outside fixtures/`)
  return new Uint8Array(await readPlain(dir, path))
}

async function fixturesOf (dir) {
  const fdir = join(dir, 'fixtures')
  let names
  try { await stat(fdir) } catch { return [] } // no fixtures/
  names = (await listPlain(dir, fdir)).filter(n => n.endsWith('.json')).sort()
  const out = []
  for (const n of names) {
    let json
    let text
    try { text = (await readPlain(dir, join(fdir, n))).toString('utf8') } catch (e) { out.push({ name: n, errors: [e.message] }); continue }
    try { json = JSON.parse(text) } catch { out.push({ name: n, errors: ['not valid JSON'] }); continue }
    if (json?.['mote-fixture'] == null) continue // a saved answer, not a fixture
    const { fixture, errors } = checkFixture(json)
    out.push({ name: n, fixture, errors })
  }
  return out
}

/** Run every fixture of a checked package. -> problems */
async function runFixtures (dir, pkg, log = console.log) {
  const problems = []
  const sources = pkg.sources || {}
  const tested = new Set()
  for (const f of await fixturesOf(dir)) {
    if (f.errors.length) { problems.push(`fixtures/${f.name}: ${f.errors.join('; ')}`); continue }
    const def = sources[f.fixture.source]
    if (!def) { problems.push(`fixtures/${f.name}: no source definition "${f.fixture.source}" in this plugin`); continue }
    const r = await runFixture(def, f.fixture, pkg.manifest.hosts, fixtureReader(dir))
    tested.add(def.id)
    if (r.ok) log(`    fixture ${f.name}: ${f.fixture.run} ok (${r.result?.items ? r.result.items.length + ' rows' : 'detail'}, ${r.requests.length} request${r.requests.length === 1 ? '' : 's'})`)
    else problems.push(`fixtures/${f.name}: ${r.problems.join('; ')}`)
  }
  for (const id of Object.keys(sources)) if (!tested.has(id)) problems.push(`source "${id}" has no fixture: add fixtures/<name>.json (SOURCES.md, "testing")`)
  return problems
}

async function validateDir (dir) {
  const r = await packageOf(dir)
  if (!r.ok) return { problems: [`${dir}: ${r.errors.join('; ')}`] }
  const n = Object.keys(r.pkg.sources || {}).length
  console.log(`ok  ${r.pkg.manifest.id} ${r.pkg.manifest.version}  ${relative(process.cwd(), dir) || '.'}  ${r.pkg.zip.length} bytes packed${n ? `, ${n} source definition${n === 1 ? '' : 's'}` : ''}${r.pkg.manifest.main ? '' : ', no code'}`)
  for (const v of r.pkg.visuals) console.log(`    picture "${v.name}": ${pacesOf(v).map((p, k) => `layer ${k + 1} (${v.layers[k].shape}) ${p}`).join(', ')}`)
  for (const p of newNameProblems(r.pkg.manifest)) console.log(`    note: ${p}; Mote refuses it from a zip or a repository where it is not installed yet`)
  for (const k of unmarkedKeys(r.pkg.manifest)) console.log(`    note: the setting "${k}" reads like a key: mark it "secret": true (with "api": 4), so that Mote hides it and leaves it out of files`)
  return { problems: (await runFixtures(dir, r.pkg)).map(p => `${r.pkg.manifest.id}: ${p}`), pkg: r.pkg }
}

async function validateRepo () {
  const list = await listRepo(dirRepo(repoRoot), diskFetcher(repoRoot))
  const problems = []
  const listed = new Set()
  for (const p of list.plugins) {
    listed.add(p.path)
    if (p.errors.length) { problems.push(`${p.id}: ${p.errors.join('; ')}`); continue }
    problems.push(...(await validateDir(join(repoRoot, p.path))).problems)
  }
  // every plugin directory is listed, so the repository offers what it holds
  for (const d of await readdir(join(repoRoot, 'plugins'))) {
    if (!(await stat(join(repoRoot, 'plugins', d))).isDirectory()) continue
    if (listed.has('plugins/' + d)) continue
    // one for a newer page than this waits outside the index; from the day the page offers its level it must be in it
    const dir = join(repoRoot, 'plugins', d)
    const api = await readPlain(dir, join(dir, 'plugin.json')).then(b => JSON.parse(b.toString('utf8')).api).catch(() => 0)
    if (Number.isInteger(api) && api > API_LEVEL) console.log(`waits  plugins/${d}  needs API level ${api}, this page offers ${API_LEVEL}: not listed yet`)
    else problems.push(`plugins/${d} is not listed in ${INDEX_FILE}`)
  }
  return problems
}

const flag = (args, name) => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v ?? '' }
const bool = (args, name) => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true }
const show = fields => {
  const f = { ...fields }
  if (f.summary && f.summary.length > 160) f.summary = f.summary.slice(0, 157) + '...'
  if (Array.isArray(f.files)) f.files = `[${f.files.length} files]`
  return JSON.stringify(f)
}
function printResult (r) {
  if (r.items) {
    console.log(`${r.items.length} rows, more: ${r.more}`)
    r.items.forEach((x, k) => console.log(`  ${k + 1}. ${show(x)}`))
  } else console.log('  ' + show(r.fields || r))
}

async function sourceOf (dir, id) {
  const r = await packageOf(dir)
  if (!r.ok) throw new Error(r.errors.join('; '))
  const def = r.pkg.sources?.[id]
  if (!def) throw new Error(`no source definition "${id}" in ${dir} (it has: ${Object.keys(r.pkg.sources || {}).join(', ') || 'none'})`)
  return { def, pkg: r.pkg }
}

async function dryRun (args) {
  const [dir, second, what, ...rest] = args
  if (second && second.endsWith('.json') && !what) {
    // one fixture
    const r = await packageOf(dir)
    if (!r.ok) throw new Error(r.errors.join('; '))
    // a fixture inside the plugin directory as named, else fixtures/<name>; always the guarded read, and a
    // refusal is final (never retried some other way)
    const named = resolve(second)
    const at = named.startsWith(resolve(dir) + sep) ? named : resolve(dir, 'fixtures', basename(second))
    const json = JSON.parse((await readPlain(dir, at)).toString('utf8'))
    const { fixture, errors } = checkFixture(json)
    if (!fixture) throw new Error(errors.join('; '))
    const def = r.pkg.sources?.[fixture.source]
    if (!def) throw new Error(`no source definition "${fixture.source}"`)
    const out = await runFixture(def, fixture, r.pkg.manifest.hosts, fixtureReader(dir))
    for (const u of out.requests) console.log('request ' + u)
    if (out.result) printResult(out.result)
    if (out.error) console.log('error: ' + out.error)
    if (!out.ok) return out.problems
    console.log('matches the fixture\'s expectations')
    return []
  }
  const response = flag(rest, '--response')
  const kind = flag(rest, '--kind')
  if (!response) throw new Error('dry-run needs --response <saved answer> (or a fixture file)')
  const { def, pkg } = await sourceOf(dir, second)
  const body = new Uint8Array(await readPlain(dirname(resolve(response)), resolve(response))) // a file the author named, but never through a link
  const fixture = { 'mote-fixture': 1, source: def.id, run: what, input: what === 'list' ? { list: rest[0] } : { query: rest.join(' '), kind }, responses: [{ file: 'x' }], expect: {} }
  const out = await runFixture(def, fixture, pkg.manifest.hosts, async () => body)
  for (const u of out.requests) console.log('request ' + u)
  if (out.error) return ['it failed: ' + out.error]
  printResult(out.result)
  return []
}

async function live (args) {
  const [dir, id, what, ...rest] = args
  const kind = flag(rest, '--kind')
  const save = flag(rest, '--save')
  const withDetail = bool(rest, '--detail')
  const { def, pkg } = await sourceOf(dir, id)
  const hosts = pkg.manifest.hosts
  const saved = []
  // the page's own request check, then Node's fetch with no redirects followed (as the page without a bridge)
  const fetch = async req => {
    const checked = checkRequest(req, hosts)
    const res = await send(checked, hosts, { bridge: null, fetch: (u, init) => globalThis.fetch(u, { ...init, mode: undefined }) })
    saved.push({ url: checked.url, type: res.type, status: res.status, body: res.body })
    return res
  }
  const src = createSource(def, { hosts, fetch })
  const input = what === 'list' ? { list: rest[0] } : { query: rest.join(' '), kind }
  const result = what === 'list' ? await src.list(rest[0], { page: 1 }) : await src.search({ ...input, page: 1 })
  for (const s of saved) console.log('request ' + s.url)
  printResult(result)
  let detail = null
  const n = saved.length
  if (withDetail && result.items[0]) {
    detail = await src.detail(result.items[0])
    for (const s of saved.slice(n)) console.log('request ' + s.url)
    console.log('detail of row 1:')
    printResult({ fields: detail })
  }
  if (save) {
    if (!/^[\w-]{1,60}$/.test(save)) throw new Error('--save takes a short name such as "search-sintel"')
    const fdir = join(dir, 'fixtures')
    await mkdir(join(fdir, 'answers'), { recursive: true })
    const files = []
    for (const [k, s] of saved.entries()) {
      const ext = s.body instanceof Uint8Array ? 'torrent' : def.requests[Object.keys(def.requests)[0]].response === 'json' && /json/.test(s.type) ? 'json' : /xml/.test(s.type) ? 'xml' : 'txt'
      const file = `answers/${save}-${k + 1}.${ext}`
      await writeFile(join(fdir, file), s.body instanceof Uint8Array ? s.body : String(s.body))
      files.push({ file, url: s.url })
    }
    const strip = f => { const o = { ...f }; delete o.files; return o }
    await writeFile(join(fdir, save + '.json'), JSON.stringify({ 'mote-fixture': 1, source: id, run: what, input, responses: files.slice(0, n), expect: { count: result.items.length, more: result.more, items: result.items.slice(0, 3).map(strip) } }, null, 2) + '\n')
    console.log(`wrote fixtures/${save}.json`)
    if (detail) {
      await writeFile(join(fdir, save + '-detail.json'), JSON.stringify({ 'mote-fixture': 1, source: id, run: 'detail', input: { fields: result.items[0] }, responses: files.slice(n), expect: { fields: strip(detail) } }, null, 2) + '\n')
      console.log(`wrote fixtures/${save}-detail.json`)
    }
  }
  return []
}

const [cmd, ...args] = process.argv.slice(2)
let problems = []
try {
  if (cmd === 'validate' && !args.length) problems = await validateRepo()
  else if (cmd === 'validate') { for (const d of args) problems.push(...(await validateDir(d)).problems) } else if (cmd === 'pack' && args[0]) {
    const r = await packageOf(args[0])
    if (r.ok) {
      const out = args[1] || `${r.pkg.manifest.id}-${r.pkg.manifest.version}.zip`
      await writeFile(out, r.pkg.zip)
      console.log(`wrote ${out} (${r.pkg.zip.length} bytes, sha256 ${r.pkg.sha256})`)
    } else problems.push(`${args[0]}: ${r.errors.join('; ')}`)
  } else if (cmd === 'dry-run' && args.length >= 2) problems = await dryRun(args)
  else if (cmd === 'live' && args.length >= 4) problems = await live(args)
  else {
    console.error('usage: node scripts/plugin.mjs validate [dir ...] | pack <dir> [out.zip] | dry-run <dir> <fixture.json> | dry-run <dir> <source> search <words>|list <id> --response <file> | live <dir> <source> search <words>|list <id> [--detail] [--save name]')
    process.exit(2)
  }
} catch (err) { problems = [err.message] }
if (problems.length) {
  for (const p of problems) console.error('FAIL ' + p)
  process.exit(1)
}
