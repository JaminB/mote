// Assemble the static site into dist/. There is no bundler: the page is plain ES modules, so
// "build" means copying exactly the files the browser needs and refusing to ship anything else.
import { cp, rm, mkdir, writeFile, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'dist')
// sw.js is the service worker; it loads sw.min.js (WebTorrent's) and js/swpolicy.js. icons/ holds the
// SVG sources next to the PNGs (scripts/icons.mjs renders them); both are served. remote/ is the remote app.
// docs/ is the documentation: its Markdown files are what docs/index.html shows, served as they are.
// probe.txt is for the bridge, not the page: it is fetched through a proxy, and must never change.
const ENTRIES = ['index.html', 'style.css', 'manifest.webmanifest', 'sw.js', 'sw.min.js', 'icons', 'js', 'vendor', 'remote', 'docs', 'probe.txt']

await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })
for (const e of ENTRIES) {
  await stat(join(root, e)) // throws (fails the build) if a required file is missing
  await cp(join(root, e), join(out, e), { recursive: true })
}
await writeFile(join(out, '.nojekyll'), '') // serve files as-is (no Jekyll processing)
console.log('built dist/:', ENTRIES.join(', '))
