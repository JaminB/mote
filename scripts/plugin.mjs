// Plugin author tooling (PLUGINS.md). No dependencies: it runs the page's own checks.
//
//   node scripts/plugin.mjs validate [dir ...]   check plugin directories; with none, this repository:
//                                                 mote-plugins.json and every plugin it lists, read the
//                                                 way the page reads a repository
//   node scripts/plugin.mjs pack <dir> [out.zip] check a plugin directory and write its package
//
// A package holds plugin.json and exactly the files it lists; nothing else in the directory (tests,
// notes) is packed. Zips are written the way the bridge's plugin store accepts them (entries in
// order, no data descriptors, no archive comment), and read back with the page's reader before saving.
import { readFile, writeFile, readdir, stat } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join, resolve, basename } from 'node:path'
import { readZip } from '../js/plugin-zip.js'
import { fromZip } from '../js/plugin-package.js'
import { listRepo, assemble, INDEX_FILE } from '../js/plugin-repo.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

// The page's repository reader, pointed at the disk: base is a directory URL.
const diskFetcher = async (url, max) => {
  const path = fileURLToPath(url)
  const bytes = new Uint8Array(await readFile(path))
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
  const manifest = JSON.parse(await readFile(join(dir, 'plugin.json'), 'utf8'))
  const parent = resolve(dir, '..')
  const r = await assemble(dirRepo(parent), { id: manifest.id, path: basename(resolve(dir)) }, diskFetcher)
  if (!r.ok) return r
  await readZip(r.pkg.zip) // throws if the writer ever produced something the reader refuses
  const again = await fromZip(r.pkg.zip)
  if (!again.ok) return again
  return r
}

async function validateRepo () {
  const list = await listRepo(dirRepo(root), diskFetcher)
  const problems = []
  const listed = new Set()
  for (const p of list.plugins) {
    listed.add(p.path)
    if (p.errors.length) { problems.push(`${p.id}: ${p.errors.join('; ')}`); continue }
    const r = await packageOf(join(root, p.path))
    if (!r.ok) problems.push(`${p.id}: ${r.errors.join('; ')}`)
    else console.log(`ok  ${p.id} ${r.pkg.manifest.version}  ${p.path}  ${r.pkg.zip.length} bytes packed`)
  }
  // every plugin directory is listed, so the repository offers what it holds
  for (const d of await readdir(join(root, 'plugins'))) {
    if (!(await stat(join(root, 'plugins', d))).isDirectory()) continue
    if (!listed.has('plugins/' + d)) problems.push(`plugins/${d} is not listed in ${INDEX_FILE}`)
  }
  return problems
}

const [cmd, ...args] = process.argv.slice(2)
let problems = []
if (cmd === 'validate' && !args.length) problems = await validateRepo()
else if (cmd === 'validate') {
  for (const d of args) {
    const r = await packageOf(d)
    if (r.ok) console.log(`ok  ${r.pkg.manifest.id} ${r.pkg.manifest.version}`)
    else problems.push(`${d}: ${r.errors.join('; ')}`)
  }
} else if (cmd === 'pack' && args[0]) {
  const r = await packageOf(args[0])
  if (r.ok) {
    const out = args[1] || `${r.pkg.manifest.id}-${r.pkg.manifest.version}.zip`
    await writeFile(out, r.pkg.zip)
    console.log(`wrote ${out} (${r.pkg.zip.length} bytes, sha256 ${r.pkg.sha256})`)
  } else problems.push(`${args[0]}: ${r.errors.join('; ')}`)
} else {
  console.error('usage: node scripts/plugin.mjs validate [dir ...] | pack <dir> [out.zip]')
  process.exit(2)
}
if (problems.length) {
  for (const p of problems) console.error('FAIL ' + p)
  process.exit(1)
}
