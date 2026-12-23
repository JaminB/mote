// Renders the app icons (icons/*.png) from their SVG sources with headless Chrome. Run by hand
// after changing an SVG (`node scripts/icons.mjs`), then commit the PNGs: the build only copies
// them, and CI never runs this. No npm dependency: Chrome's own --screenshot does the rendering.
// Chrome is found at its usual install paths, or set CHROME to the executable.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const icons = join(root, 'icons')

// [source svg, size, output png]
const JOBS = [
  ['mote.svg', 192, 'icon-192.png'],
  ['mote.svg', 512, 'icon-512.png'],
  ['mote-maskable.svg', 512, 'maskable-512.png'],
  ['mote-maskable.svg', 180, 'apple-touch-icon.png'],
  ['remote.svg', 192, 'remote-192.png'],
  ['remote.svg', 512, 'remote-512.png'],
  ['remote-maskable.svg', 512, 'remote-maskable-512.png'],
  ['remote-maskable.svg', 180, 'remote-180.png']
]

const CANDIDATES = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser'
].filter(Boolean)
const chrome = CANDIDATES.find(p => existsSync(p))
if (!chrome) throw new Error('Chrome not found; set CHROME to its executable')

const profile = mkdtempSync(join(tmpdir(), 'mote-icons-'))
try {
  for (const [svg, size, png] of JOBS) {
    const out = join(icons, png)
    // Chrome keeps a minimum window width, so the SVG is drawn at its exact size in the top-left
    // corner of a page and the screenshot is cut to that square.
    const page = join(profile, 'icon.html')
    const markup = readFileSync(join(icons, svg), 'utf8').replace('<svg ', `<svg width="${size}" height="${size}" style="display:block" `)
    writeFileSync(page, `<!doctype html><html><body style="margin:0;background:transparent">${markup}</body></html>`)
    const r = spawnSync(chrome, [
      '--headless', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
      `--user-data-dir=${profile}`, '--force-device-scale-factor=1', '--default-background-color=00000000',
      `--window-size=${size},${size}`, `--screenshot=${out}`, pathToFileURL(page).href
    ], { stdio: 'pipe', timeout: 60000 })
    if (r.status !== 0 || !existsSync(out)) throw new Error(`rendering ${png} failed: ${r.stderr}`)
    console.log('wrote icons/' + png)
  }
} finally {
  rmSync(profile, { recursive: true, force: true })
}
