// Mote knows no network by name (rule: only a driver in the bridge and the plugin that brings it may name one). The documents for people
// (docs/, bridge/API.md) may say which networks the released bridge speaks; nothing that runs does. The names come from
// the bridge's drivers themselves, so none has to stand here. The two test drivers have everyday words for names and are left out.
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const DRIVERS = 'bridge/src/net/drivers'
const TEST_DRIVERS = ['example', 'shelf']
const PLACES = ['js', 'remote', 'android', 'scripts', 'test', 'index.html', 'style.css', 'sw.js', 'PLUGINS.md', 'SOURCES.md', 'README.md']
const TEXT = new Set(['.js', '.mjs', '.html', '.css', '.md', '.json', '.kt', '.kts', '.xml', '.toml', '.rs', '.sh', '.py', '.txt', '.properties', '.webmanifest', '.pro'])

function * files (path) {
  if (!existsSync(path)) return
  if (!statSync(path).isDirectory()) { if (TEXT.has(extname(path))) yield path; return }
  for (const f of readdirSync(path)) if (!['node_modules', 'build', 'target', '.gradle'].includes(f)) yield * files(join(path, f))
}
/** A driver's id is its directory's name; what it calls itself is a `name: "…"` in its files. */
function driverNames (root) {
  const at = join(root, DRIVERS)
  if (!existsSync(at)) return []
  return readdirSync(at).filter(d => statSync(join(at, d)).isDirectory() && !TEST_DRIVERS.includes(d)).map(id => {
    const says = [...files(join(at, id))].flatMap(f => [...readFileSync(f, 'utf8').matchAll(/\bname:\s*"([^"]{1,40})"/g)].map(m => m[1]))
    return { id, words: [...new Set([id, ...says])] }
  })
}
// The word in any case, also inside an identifier: fooBar and foo_bar both hold "foo", "food" does not.
const plain = s => s.replace(/(\p{Ll}|\d)(\p{Lu})/gu, '$1 $2').replace(/[^\p{L}\d]+/gu, ' ').toLowerCase()
// `low` is the text in lower case. The two spellings below only put spaces into a text and take no letter out of a run, so a word whose
// parts are not all in `low` is in neither: they are made for the few files that could hold it, not for the whole tree for every word.
const names = (text, word, low = text.toLowerCase()) => {
  const w = word.replace(/[^\p{L}\d]+/gu, ' ').trim().toLowerCase()
  return w.split(' ').every(part => low.includes(part)) && [text.replace(/[^\p{L}\d]+/gu, ' ').toLowerCase(), plain(text)].some(t => (' ' + t + ' ').includes(' ' + w + ' '))
}

describe('no network is named', () => {
  it('in the page, the documents, the app or the tests', () => {
    const drivers = driverNames(ROOT)
    for (const d of drivers) expect(d.words.length, `${d.id}: its facts' name was not found; teach driverNames() where it stands`).toBeGreaterThan(1)
    const words = drivers.flatMap(d => d.words)
    const found = !words.length ? [] : PLACES.flatMap(p => [...files(join(ROOT, p))]).flatMap(f => { const t = readFileSync(f, 'utf8'); const low = t.toLowerCase(); return words.filter(w => names(t, w, low)).map(w => `${f}: ${w}`) })
    expect(found).toEqual([])
  }, 30000) // reads every file of the tree, some 9 MB: slow on a busy PC
  it('and a planted name is found, in any case and inside an identifier', () => {
    for (const t of ['on Zorbnet today', 'ZORBNET', 'zorbnetRows', 'open_zorbnet', 'myZorbnet = 1', 'zorbnet.js']) expect(names(t, 'zorbnet'), t).toBe(true)
    for (const t of ['zorbnets', 'azorbnet', 'net zorb']) expect(names(t, 'zorbnet'), t).toBe(false)
    expect(names('the Zorb  Net people', 'Zorb Net')).toBe(true)
  })
})
