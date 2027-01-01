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
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse, headingIdsOf, titleOf, slug, MD_LIMITS } from '../js/markdown.js'
import { parseNav, docRoute, INDEX } from '../js/docsite.js'
import { settingFields } from '../js/bridgeinfo.js'
import { pivotRow, subnavFor, NAV_TEXT } from '../js/nav.js'
import { SHORTCUT_KEYS } from '../js/keys.js'
import { FIELDS as SEARCH_FIELDS } from '../js/query.js'
import { parseRoute } from '../js/routes.js'
import { PERMISSIONS } from '../js/plugin-manifest.js'
import { REMOTE_HELP } from '../js/pad-remote.js'
import { USES, TEXT as UTEXT } from '../js/uses.js'
import { TEXT as CTEXT } from '../js/connect.js'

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

// The bridge's start flags: every quoted "--flag" or "-X" in the files that read the command line (FLAG_FILES), once
// comments and test modules are taken out, so a test string or a comment elsewhere in bridge/src does not count.
const FLAG_FILES = ['bridge/src/lib.rs', 'bridge/src/install.rs']
function rustCode (src) {
  let out = ''
  for (let i = 0; i < src.length;) {
    const c = src[i]
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 2; out += ' '; continue }
    if (c === '"') {
      let j = i + 1
      while (j < src.length && src[j] !== '"') j += src[j] === '\\' ? 2 : 1
      out += src.slice(i, j + 1); i = j + 1; continue
    }
    if (c === "'" && (src[i + 2] === "'" || src[i + 1] === '\\')) {
      const e = src.indexOf("'", i + 2 + (src[i + 1] === '\\' ? 1 : 0))
      out += "' '"; i = e < 0 ? src.length : e + 1; continue
    }
    out += c; i++
  }
  // a #[cfg(test)] module, braces counted outside strings
  for (let m; (m = /#\[cfg\(test\)\]\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*\{/.exec(out));) {
    let depth = 1
    let j = m.index + m[0].length
    for (; j < out.length && depth; j++) {
      if (out[j] === '"') { j++; while (j < out.length && out[j] !== '"') j += out[j] === '\\' ? 2 : 1; continue }
      if (out[j] === '{') depth++
      else if (out[j] === '}') depth--
    }
    out = out.slice(0, m.index) + out.slice(j)
  }
  return out
}
const flagsIn = src => [...rustCode(src).matchAll(/"(--[a-z][a-z-]*|-[A-Za-z])"/g)].map(m => m[1])
const flags = () => [...new Set(FLAG_FILES.flatMap(f => flagsIn(read(f))))].sort()

describe('docs: the flag scan', () => {
  it.each([
    ['a real flag', 'if flag("--new-thing") {}', ['--new-thing']],
    ['a short one', 'a == "--version" || a == "-V"', ['--version', '-V']],
    ['in a line comment', '// run with "--bogus-flag"\nlet x = 1', []],
    ['in a block comment', '/* "--bogus" */ flag("--real")', ['--real']],
    ['a URL is no comment', 'let s = "https://x.example/"; flag("--after-url")', ['--after-url']],
    ['in a test module', 'fn a() { flag("--kept") }\n#[cfg(test)]\nmod tests {\n  fn t() { let v = "--bogus-test"; let b = "}"; if x { } }\n}\nfn b() { flag("--also") }', ['--kept', '--also']],
    ['a message, not a flag', 'format!("--cache-limit: cannot read {s:?}")', []],
    ['a char literal with a quote', "let q = '\"'; flag(\"--after-char\")", ['--after-char']]
  ])('%s', (_, src, want) => expect(flagsIn(src)).toEqual(want))
})

describe('docs: what a user can see or set is described', () => {
  it.each(settingFields().map(f => [f.label, f]))('the bridge setting **%s**', (label, f) => {
    expect(inBold(label), `docs/ does not describe the bridge setting "${label}" (${f.key}, js/bridgeinfo.js). In docs/bridge.md, under Settings, write **${label}** and say what it does, when it applies and what it tells whom.`).toBe(true)
  })

  it.each(settingFields().filter(f => f.more).map(f => [f.label, f]))('**more** beside **%s** leads to a heading that describes it', (label, f) => {
    const { src, nodes } = byId.get('bridge')
    expect(headingIdsOf(nodes), `docs/bridge.md has no heading #${f.more} (${f.key}, js/bridgeinfo.js)`).toContain(f.more)
    const part = src.split(/^#+ /m).find(p => p.split('\n')[0].toLowerCase().replaceAll(' ', '-') === f.more)
    expect(part, `docs/bridge.md, #${f.more} does not describe **${label}**`).toContain(`- **${label}**`)
  })

  const sections = () => {
    const row = pivotRow({ tabs: [{ pid: 'a.b', id: 't', label: 't', name: 'A' }] }).map(p => p.label)
    const settings = subnavFor({ view: 'plugins' }).links.map(l => l.label)
    return [...new Set([...row, NAV_TEXT.settings, ...settings])]
  }
  it.each(sections())('the section or tab **%s**', label => {
    expect(inBold(label), `docs/ does not name the section "${label}" (js/routes.js, js/nav.js). In docs/getting-started.md, under "Finding your way around", write **${label}** and say what it holds.`).toBe(true)
  })

  const KEY_WORD = { ' ': 'Space', ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', Escape: 'Esc', PageUp: 'Page Up', PageDown: 'Page Down' }
  const keyWord = k => KEY_WORD[k] || (k.length === 1 ? k.toUpperCase() : k)
  const keys = () => [
    ...SHORTCUT_KEYS.everywhere.map(keyWord),
    ...SHORTCUT_KEYS.theater.map(keyWord),
    ...SHORTCUT_KEYS.book.map(keyWord),
    ...SHORTCUT_KEYS.bookShift.map(k => 'Shift+' + keyWord(k)),
    ...SHORTCUT_KEYS.reader.map(keyWord),
    ...SHORTCUT_KEYS.readerShift.map(k => 'Shift+' + keyWord(k)),
    ...SHORTCUT_KEYS.music.map(keyWord),
    ...SHORTCUT_KEYS.musicShift.map(k => 'Shift+' + keyWord(k))
  ]
  it.each([...new Set(keys())])('the key `%s`', word => {
    expect(inCode(word), `docs/ does not describe the key ${word} (js/keys.js). Add it to the table under "Keyboard shortcuts" in docs/playing.md as \`${word}\`.`).toBe(true)
  })

  it.each(SEARCH_FIELDS)('the search field `%s:`', field => {
    expect(all.includes('`' + field + ':'), `docs/ does not describe the search field ${field}: (js/query.js). Add \`${field}:\` with an example to the table under "Search" in docs/library.md.`).toBe(true)
  })

  it('the bridge reads start flags (the scan works)', () => {
    expect(flags()).toEqual(expect.arrayContaining(['--lan', '--cache-limit', '--no-cache', '--uninstall', '--version', '-V']))
    expect(flags()).not.toContain('--cache-limit: cannot read')
  })
  it.each(flags())('the start flag `%s`', flag => {
    expect(inCode(flag), `docs/ does not describe the bridge's start flag ${flag} (bridge/src). Add it to the table under "Start flags" in docs/bridge.md as \`${flag}\`.`).toBe(true)
  })
})

describe('docs: what a plugin may ask for is explained', () => {
  const plugins = byId.get('plugins')?.src || ''
  it.each(Object.entries(PERMISSIONS))('the permission %s, in the install dialog\'s words', (name, words) => {
    expect(plugins.includes(words), `docs/plugins.md does not quote the permission "${name}" (js/plugin-manifest.js PERMISSIONS). Add its sentence, exactly as the install dialog shows it, to the table under "The dialog before installing".`).toBe(true)
  })
})

describe('docs: the page itself', () => {
  const html = read('docs/index.html')
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1])
  it('no heading can take one of the shell\'s ids: they have capitals, which slug never makes', () => {
    expect(ids.length).toBeGreaterThan(10)
    for (const id of ids) {
      expect(id, `docs/index.html: the id "${id}" could be a heading's; give it a capital letter`).toMatch(/[A-Z]/)
      expect(slug(id)).not.toBe(id)
    }
    for (const t of ['dsToc', 'DS-TOC', 'ds-toc', 'Ds Toc', 'İds', 'ǅx']) expect(slug(t)).toBe(slug(t).toLowerCase())
    for (const d of docs) for (const id of headingIdsOf(d.nodes)) expect(ids).not.toContain(id)
  })
  it('the shell finds its own elements by id, once, never by a selector a document could answer', () => {
    const site = read('docs/site.js')
    expect(site).not.toMatch(/querySelector(All)?\(\s*['"`]#/)
    expect(site).not.toMatch(/document\.querySelector/)
    for (const [, id] of site.matchAll(/'(ds[A-Z]\w*)'/g)) expect(ids, `docs/site.js asks for #${id}, which docs/index.html lacks`).toContain(id)
  })
  it('the page carries a strict CSP', () => {
    expect(html).toContain(`content="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'"`)
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/)
    expect(html).not.toMatch(/\sstyle=|<style/)
  })
})

describe('docs: shipped and kept offline', () => {
  it('the build copies docs/', () => {
    expect(read('scripts/build.mjs')).toMatch(/const ENTRIES = \[[^\]]*'docs'/)
  })
  it('the app links to them', () => {
    expect(read('index.html')).toMatch(/<a id="help-link"[^>]* href="docs\/"/)
  })
  it('the remote app links to the remotes guide, which exists', () => {
    expect(REMOTE_HELP.startsWith('../docs/#/')).toBe(true)
    const r = docRoute(REMOTE_HELP.slice('../docs/'.length), nav.pages)
    expect(r.id, `${REMOTE_HELP} is no page of docs/nav.json`).toBe('remotes')
    expect(r.anchor).toBeNull()
    // two links: in the remote's menu (function mainMenu) and on its pair screen (function pairScreen)
    const remote = read('remote/remote.js')
    for (const fn of ['mainMenu', 'pairScreen']) {
      const body = remote.slice(remote.indexOf(`function ${fn} (`), remote.indexOf('\n  function ', remote.indexOf(`function ${fn} (`) + 1))
      expect(body, `remote/remote.js: ${fn} has no help link to the remotes guide (href: at(REMOTE_HELP))`).toMatch(/href: at\(REMOTE_HELP\)/)
    }
  })
})

describe('docs: VPNs and your home network', () => {
  it('the app links to it wherever it says that a VPN may block devices at home', () => {
    const app = read('js/app.js')
    expect(app).toMatch(/const vpnHelp = \(\) => docsLink\([^)]*, 'vpn', undefined, 'vpn-help'\)/)
    expect(app).toMatch(/words\.vpn, ' ', vpnHelp\(\)/) // a linked Mote's own page
    expect(app).toMatch(/VPN_SAID\.includes\(x\) && \[' ', vpnHelp\(\)\]/) // every screen of the dialog that links a device
    expect(app).toMatch(/t\.vpn, ' ', vpnHelp\(\)/) // its row on the devices page
    expect(app.match(/words\.vpn\b/g)).toHaveLength(2)
  })
  it('the pages that speak of a VPN in the way link to it', () => {
    for (const id of ['troubleshooting', 'devices', 'motes', 'remotes', 'README']) {
      expect(targets(byId.get(id).nodes).some(t => t.link?.kind === 'doc' && t.link.page === 'vpn'), id).toBe(true)
    }
  })
})

describe('docs: connect your devices', () => {
  const page = read('docs/connect.md')
  it('names every use case of the tab as the tab does, and the controls of "link a device"', () => {
    for (const u of USES.filter(u => !u.soon)) expect(page, u.name).toContain(`**${u.name}**`)
    for (const s of [UTEXT.connect, UTEXT.startConnect, CTEXT.remoteDot, CTEXT.phoneDot, CTEXT.computerDot, CTEXT.otherDot, CTEXT.listOnly, CTEXT.mine, CTEXT.other, UTEXT.devices]) expect(page, s).toContain(`**${s}**`)
  })
  it('the app links to it from "this mote", from the question and from the code', () => {
    const app = read('js/app.js')
    expect(app.match(/docsLink\(CTEXT\.help, 'connect', undefined, 'cn-help'\)/g)).toHaveLength(2)
    expect(app).toMatch(/docsLink\(CTEXT\.help, 'connect', undefined, 'us-help'\)/)
  })
})
