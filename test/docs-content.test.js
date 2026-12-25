// The documentation stays current: this test fails the build when docs/ falls behind the code. It reads the real
// sources (the bridge page's settings, the sections, the keyboard shortcuts, the search fields, the bridge's
// start flags) and asks that each be named in some document, in the form a reader would see it:
//
//   a setting, a section or a tab      in bold, as the page labels it:  **cache limit**, **movies**, **nearby**
//   a key                              in backticks:                     `K`, `Shift+Left`, `Esc`
//   a search field                     in backticks, with its colon:     `year:`
//   a start flag                       in backticks:                     `--cache-limit`
//
// It also checks the documents themselves: the manifest lists every page and no other, every page parses with
// nothing outside the renderer's subset and under its caps, and every link, anchor and image resolves.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse, headingIdsOf, titleOf, MD_LIMITS } from '../js/markdown.js'
import { parseNav, INDEX } from '../js/docsite.js'
import { settingFields } from '../js/bridgeinfo.js'
import { pivotRow, subnavFor, NAV_TEXT } from '../js/nav.js'
import { SHORTCUT_KEYS } from '../js/keys.js'
import { FIELDS as SEARCH_FIELDS } from '../js/query.js'
import { parseRoute } from '../js/routes.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const docsDir = join(root, 'docs')
const read = p => readFileSync(join(root, p), 'utf8')

const nav = parseNav(JSON.parse(read('docs/nav.json')))
const files = readdirSync(docsDir).filter(f => f.endsWith('.md')).sort()
const docs = files.map(f => {
  const src = read('docs/' + f)
  return { file: f, id: f.slice(0, -3), src, ...parse(src) }
})
const byId = new Map(docs.map(d => [d.id, d]))
const all = docs.map(d => d.src).join('\n')

// Every link and image in a parsed document, walked once.
function targets (nodes) {
  const out = []
  const walk = list => {
    for (const x of list || []) {
      if (x.t === 'a') out.push({ link: x.target })
      if (x.t === 'img') out.push({ image: x.target })
      if (x.kids) walk(x.kids)
      if (x.items) for (const it of x.items) walk(it.kids)
      if (x.t === 'table') for (const row of [x.head, ...x.rows]) for (const c of row) walk(c)
    }
  }
  walk(nodes)
  return out
}

const inBold = label => all.includes(`**${label}**`)
const inCode = text => all.includes('`' + text + '`') || all.includes('`' + text + ' ')

describe('docs: the pages', () => {
  it('the manifest is valid', () => {
    expect(nav, 'docs/nav.json is not a valid manifest (see parseNav in js/docsite.js)').not.toBeNull()
  })

  it('every page in the manifest exists, and every .md in docs/ is in the manifest', () => {
    const listed = nav.pages.map(p => p.file).sort()
    for (const f of listed) expect(files, `docs/nav.json lists ${f}, which is not in docs/`).toContain(f)
    for (const f of files) expect(listed, `docs/${f} is not in docs/nav.json: add it to a section there`).toContain(f)
  })

  it.each(docs.map(d => [d.file, d]))('%s parses with nothing outside the subset, under the caps', (file, d) => {
    expect(d.src.length, `docs/${file} is over the renderer's cap of ${MD_LIMITS.chars} characters: split it`).toBeLessThanOrEqual(MD_LIMITS.chars)
    const said = d.issues.map(i => `docs/${file}:${i.line}: ${i.text}`)
    expect(said, 'write these in the subset js/markdown.js reads (its header lists it)').toEqual([])
  })

  it.each(docs.map(d => [d.file, d]))('%s has one title, the one the manifest gives', (file, d) => {
    const h1 = d.nodes.filter(x => x.t === 'h' && x.level === 1)
    expect(h1.length, `docs/${file} needs exactly one # heading, first`).toBe(1)
    expect(d.nodes[0], `docs/${file} must start with its # heading`).toBe(h1[0])
    const listed = nav.pages.find(p => p.file === file)
    expect(titleOf(d.nodes), `docs/nav.json gives docs/${file} another title`).toBe(listed?.title)
  })

  it.each(docs.map(d => [d.file, d]))('%s: every link, anchor and image resolves', (file, d) => {
    const ids = headingIdsOf(d.nodes)
    for (const t of targets(d.nodes)) {
      if (t.image) {
        expect(existsSync(join(docsDir, t.image.src)), `docs/${file}: the image docs/${t.image.src} does not exist`).toBe(true)
        continue
      }
      const l = t.link
      if (l.kind === 'anchor') expect(ids, `docs/${file}: no heading with the id #${l.anchor} on this page`).toContain(l.anchor)
      if (l.kind === 'doc') {
        const other = byId.get(l.page)
        expect(other, `docs/${file}: links to ${l.page}.md, which does not exist`).toBeTruthy()
        if (l.anchor) expect(headingIdsOf(other.nodes), `docs/${file}: ${l.page}.md has no heading with the id #${l.anchor}`).toContain(l.anchor)
      }
      if (l.kind === 'repo') expect(existsSync(join(root, l.path)), `docs/${file}: ../${l.path} is not a file of the repository`).toBe(true)
      if (l.kind === 'app') {
        const r = parseRoute(l.route)
        expect(l.route === '#/' || r.view !== 'home', `docs/${file}: ../${l.route} is not one of the app's routes (js/routes.js)`).toBe(true)
      }
    }
  })

  it('the index lists every other page', () => {
    const linked = new Set(targets(byId.get(INDEX).nodes).filter(t => t.link?.kind === 'doc').map(t => t.link.page))
    for (const p of nav.pages) if (p.id !== INDEX) expect([...linked], `docs/README.md does not link to ${p.file}: add it under "The pages"`).toContain(p.id)
  })
})

describe('docs: what a user can see or set is described', () => {
  it.each(settingFields().map(f => [f.label, f]))('the bridge setting **%s**', (label, f) => {
    expect(inBold(label), `docs/ does not describe the bridge setting "${label}" (${f.key}, js/bridgeinfo.js). In docs/bridge.md, under Settings, write **${label}** and say what it does, when it applies and what it tells whom.`).toBe(true)
  })

  const sections = () => {
    const row = pivotRow({ tabs: [{ pid: 'a.b', id: 't', label: 't', name: 'A' }] }).map(p => p.label)
    const devices = subnavFor({ view: 'bridges', tab: 'libraries' }, { bridge: true, nearbyKnown: true }).links.map(l => l.label)
    const settings = subnavFor({ view: 'plugins' }).links.map(l => l.label)
    return [...new Set([...row, NAV_TEXT.settings, ...devices, ...settings])]
  }
  it.each(sections())('the section or tab **%s**', label => {
    expect(inBold(label), `docs/ does not name the section "${label}" (js/routes.js, js/nav.js). In docs/getting-started.md, under "Finding your way around", write **${label}** and say what it holds.`).toBe(true)
  })

  const KEY_WORD = { ' ': 'Space', ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', Escape: 'Esc' }
  const keyWord = k => KEY_WORD[k] || (k.length === 1 ? k.toUpperCase() : k)
  const keys = () => [
    ...SHORTCUT_KEYS.everywhere.map(keyWord),
    ...SHORTCUT_KEYS.theater.map(keyWord),
    ...SHORTCUT_KEYS.book.map(keyWord),
    ...SHORTCUT_KEYS.bookShift.map(k => 'Shift+' + keyWord(k))
  ]
  it.each([...new Set(keys())])('the key `%s`', word => {
    expect(inCode(word), `docs/ does not describe the key ${word} (js/keys.js). Add it to the table under "Keyboard shortcuts" in docs/playing.md as \`${word}\`.`).toBe(true)
  })

  it.each(SEARCH_FIELDS)('the search field `%s:`', field => {
    expect(all.includes('`' + field + ':'), `docs/ does not describe the search field ${field}: (js/query.js). Add \`${field}:\` with an example to the table under "Search" in docs/library.md.`).toBe(true)
  })

  // every "--flag" the bridge's code reads
  const rust = dir => readdirSync(dir).flatMap(f => statSync(join(dir, f)).isDirectory() ? rust(join(dir, f)) : f.endsWith('.rs') ? [join(dir, f)] : [])
  const flags = () => [...new Set(rust(join(root, 'bridge', 'src')).flatMap(f => [...readFileSync(f, 'utf8').matchAll(/"(--[a-z][a-z-]*)"/g)].map(m => m[1])))].sort()
  it('the bridge reads start flags (the scan works)', () => {
    expect(flags()).toEqual(expect.arrayContaining(['--lan', '--cache-limit', '--no-cache', '--uninstall']))
  })
  it.each(flags())('the start flag `%s`', flag => {
    expect(inCode(flag), `docs/ does not describe the bridge's start flag ${flag} (bridge/src). Add it to the table under "Start flags" in docs/bridge.md as \`${flag}\`.`).toBe(true)
  })
})

describe('docs: shipped and kept offline', () => {
  it('the build copies docs/', () => {
    expect(read('scripts/build.mjs')).toMatch(/const ENTRIES = \[[^\]]*'docs'/)
  })
  it('the app links to them', () => {
    expect(read('index.html')).toMatch(/<a id="help-link"[^>]* href="docs\/"/)
  })
})
