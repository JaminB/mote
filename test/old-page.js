// The library of a page people already have, to run over what this one writes (the bridge's mirror and an open tab bring the two
// together). fixtures/page-<tag>.json.gz holds its files as released: { name: text }, everything library.js, playlists.js, sync.js,
// libfile.js and libplan.js import. Made, and checked, from the repository's history:
//   node test/old-page.js bridge-v0.10.2
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'

const file = tag => new URL(`./fixtures/page-${tag}.json.gz`, import.meta.url)

function collect (tag) {
  const out = {}
  const todo = ['library.js', 'playlists.js', 'sync.js', 'libfile.js', 'libplan.js']
  while (todo.length) {
    const name = todo.pop()
    if (name in out) continue
    out[name] = execFileSync('git', ['show', `${tag}:js/${name}`], { encoding: 'utf8' })
    for (const [, dep] of out[name].matchAll(/from '\.\/([\w.-]+)'/g)) todo.push(dep)
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a < b ? -1 : 1))
}

/** -> { load(name): the module, a new one at each call; remove() } */
export function oldPage (tag) {
  const dir = mkdtempSync(join(tmpdir(), 'mote-old-'))
  mkdirSync(join(dir, 'js'))
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  for (const [name, text] of Object.entries(JSON.parse(gunzipSync(readFileSync(file(tag))).toString()))) writeFileSync(join(dir, 'js', name), text)
  let n = 0
  return {
    load: name => import(/* @vite-ignore */ pathToFileURL(join(dir, 'js', name)).href + '?n=' + n++),
    remove: () => rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tag = process.argv[2]
  writeFileSync(file(tag), gzipSync(JSON.stringify(collect(tag)), { level: 9 }))
}
