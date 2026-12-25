import { describe, it, expect } from 'vitest'
import { parseNav, headerOffset, docHref, docRoute, neighbours, editUrl, repoUrl, siteLink, searchIndex, searchDocs, toDom, INDEX, NAV_LIMITS } from '../js/docsite.js'
import { parse } from '../js/markdown.js'
import { El } from './fakedom.js'

const NAV = {
  sections: [
    { title: 'Start', pages: [{ file: 'README.md', title: 'Index' }, { file: 'getting-started.md', title: 'Getting started' }] },
    { title: 'More', pages: [{ file: 'bridge.md', title: 'The bridge' }] }
  ]
}

describe('docsite: the manifest', () => {
  it('reads sections and pages in reading order', () => {
    const n = parseNav(NAV)
    expect(n.sections.map(s => s.title)).toEqual(['Start', 'More'])
    expect(n.pages).toEqual([
      { id: 'README', file: 'README.md', title: 'Index' },
      { id: 'getting-started', file: 'getting-started.md', title: 'Getting started' },
      { id: 'bridge', file: 'bridge.md', title: 'The bridge' }
    ])
  })

  const bad = (sections) => ({ sections })
  const page = (file, title = 'T') => ({ file, title })
  it.each([
    ['not an object', null],
    ['no sections', {}],
    ['empty sections', bad([])],
    ['too many sections', bad(Array.from({ length: NAV_LIMITS.sections + 1 }, (_, i) => ({ title: 's' + i, pages: [page(i ? `p${i}.md` : 'README.md')] })))],
    ['a section without a title', bad([{ pages: [page('README.md')] }])],
    ['a section without pages', bad([{ title: 'S', pages: [] }])],
    ['a title too long', bad([{ title: 'x'.repeat(NAV_LIMITS.title + 1), pages: [page('README.md')] }])],
    ['a blank page title', bad([{ title: 'S', pages: [page('README.md', '  ')] }])],
    ['a path', bad([{ title: 'S', pages: [page('README.md'), page('../x.md')] }])],
    ['a folder', bad([{ title: 'S', pages: [page('README.md'), page('sub/x.md')] }])],
    ['not Markdown', bad([{ title: 'S', pages: [page('README.md'), page('x.html')] }])],
    ['upper case', bad([{ title: 'S', pages: [page('README.md'), page('Bridge.md')] }])],
    ['a page twice', bad([{ title: 'S', pages: [page('README.md'), page('a.md')] }, { title: 'T', pages: [page('a.md')] }])],
    ['no index', bad([{ title: 'S', pages: [page('a.md')] }])],
    ['too many pages', bad([{ title: 'S', pages: [page('README.md'), ...Array.from({ length: NAV_LIMITS.pages }, (_, i) => page(`p${i}.md`))] }])]
  ])('refuses %s', (_, json) => {
    expect(parseNav(json)).toBeNull()
  })
})

describe('docsite: routes', () => {
  const pages = parseNav(NAV).pages
  it.each([
    ['', { id: INDEX, anchor: null }],
    ['#', { id: INDEX, anchor: null }],
    ['#/', { id: INDEX, anchor: null }],
    ['#/README', { id: INDEX, anchor: null }],
    ['#/README/not-written-yet', { id: INDEX, anchor: 'not-written-yet' }],
    ['#/bridge', { id: 'bridge', anchor: null }],
    ['#/bridge/', { id: 'bridge', anchor: null }],
    ['#/bridge/start-flags', { id: 'bridge', anchor: 'start-flags' }],
    ['#/bridge/%C3%A7a', { id: 'bridge', anchor: 'ça' }],
    ['#heading', { id: INDEX, anchor: null }]
  ])('%j', (hash, want) => expect(docRoute(hash, pages)).toEqual(want))

  it.each([
    ['#/nope', 'nope'],
    ['#/bridge/a/b', 'bridge/a/b'],
    ['#/%E0%A4%A', '%E0%A4%A'],
    ['#/' + 'x'.repeat(300), 'x'.repeat(78)]
  ])('unknown %j', (hash, asked) => {
    const r = docRoute(hash, pages)
    expect(r.id).toBeNull()
    expect(r.asked.startsWith(asked.slice(0, 20))).toBe(true)
    expect(r.asked.length).toBeLessThanOrEqual(80)
  })

  it('a part of the address longer than 200 characters is no page', () => {
    expect(docRoute('#/bridge/' + 'a'.repeat(200), pages)).toEqual({ id: 'bridge', anchor: 'a'.repeat(200) })
    expect(docRoute('#/bridge/' + 'a'.repeat(201), pages).id).toBeNull()
    expect(docRoute('#/' + 'b'.repeat(201), pages).id).toBeNull()
  })

  it('builds the addresses the router reads back', () => {
    expect(docHref(INDEX)).toBe('#/')
    expect(docHref(INDEX, 'x')).toBe('#/README/x')
    expect(docHref('bridge')).toBe('#/bridge')
    expect(docHref('bridge', 'the-log')).toBe('#/bridge/the-log')
    for (const [id, a] of [[INDEX, null], [INDEX, 'x'], ['bridge', null], ['bridge', 'the-log']]) expect(docRoute(docHref(id, a), pages)).toEqual({ id, anchor: a })
  })

  it('previous and next', () => {
    expect(neighbours(pages, INDEX)).toEqual({ prev: null, next: pages[1] })
    expect(neighbours(pages, 'getting-started')).toEqual({ prev: pages[0], next: pages[2] })
    expect(neighbours(pages, 'bridge')).toEqual({ prev: pages[1], next: null })
    expect(neighbours(pages, 'nope')).toEqual({ prev: null, next: null })
  })

  it('GitHub addresses', () => {
    expect(editUrl('bridge.md')).toBe('https://github.com/JaminB/mote/edit/main/docs/bridge.md')
    expect(repoUrl('bridge/API.md', 'flags')).toBe('https://github.com/JaminB/mote/blob/main/bridge/API.md#flags')
    expect(repoUrl('PLUGINS.md')).toBe('https://github.com/JaminB/mote/blob/main/PLUGINS.md')
  })
})

describe('docsite: links on the site', () => {
  it.each([
    [{ kind: 'doc', page: 'bridge', anchor: null }, 'playing', { href: '#/bridge', external: false }],
    [{ kind: 'doc', page: 'README', anchor: null }, 'playing', { href: '#/', external: false }],
    [{ kind: 'doc', page: 'bridge', anchor: 'the-log' }, 'playing', { href: '#/bridge/the-log', external: false }],
    [{ kind: 'anchor', anchor: 'search' }, 'library', { href: '#/library/search', external: false }],
    [{ kind: 'anchor', anchor: 'x' }, undefined, { href: '#/README/x', external: false }],
    [{ kind: 'app', route: '#/' }, 'bridge', { href: '../', external: false }],
    [{ kind: 'app', route: '#/settings/bridge' }, 'bridge', { href: '../#/settings/bridge', external: false }],
    [{ kind: 'repo', path: 'PLUGINS.md', anchor: null }, 'README', { href: 'https://github.com/JaminB/mote/blob/main/PLUGINS.md', external: true }],
    [{ kind: 'ext', url: 'https://example.org/' }, 'README', { href: 'https://example.org/', external: true }]
  ])('%j from %s', (target, from, want) => expect(siteLink(target, from)).toEqual(want))

  it('anything else is no link', () => {
    expect(siteLink({ kind: 'other' })).toBeNull()
    expect(siteLink(null)).toBeNull()
  })
})

describe('docsite: search', () => {
  const docs = [
    { id: 'README', title: 'Mote documentation', nodes: parse('# Mote documentation\n\nIntro about torrents.\n\n## The pages\n\nA list.').nodes },
    { id: 'bridge', title: 'The bridge', nodes: parse('# The bridge\n\nIt fetches torrents.\n\n## Start flags\n\nUse `--cache-limit` for the cache.\n\n### Windows\n\nRun the program.').nodes },
    { id: 'playing', title: 'Playing', nodes: parse('# Playing\n\n## Keyboard shortcuts\n\n| Key | What |\n| - | - |\n| `K` | play or pause the bridge stream |').nodes }
  ]
  const index = searchIndex(docs)

  it('cuts pages into sections at h2 and h3', () => {
    expect(index.map(e => [e.page, e.anchor, e.heading])).toEqual([
      ['README', null, ''], ['README', 'the-pages', 'The pages'],
      ['bridge', null, ''], ['bridge', 'start-flags', 'Start flags'], ['bridge', 'windows', 'Windows'],
      ['playing', null, ''], ['playing', 'keyboard-shortcuts', 'Keyboard shortcuts']
    ])
    expect(index[3].text).toBe('Use --cache-limit for the cache.')
    expect(searchIndex(null)).toEqual([])
    expect(searchIndex([{ id: 'x', title: 'X' }])).toEqual([{ page: 'x', title: 'X', anchor: null, heading: '', text: '', order: 0 }])
  })

  it('ranks the title, then the heading, then the text; every word must match', () => {
    const r = searchDocs(index, 'bridge')
    expect(r.map(x => [x.page, x.anchor])).toEqual([['bridge', null], ['bridge', 'start-flags'], ['bridge', 'windows'], ['playing', 'keyboard-shortcuts']])
    expect(r[0].score).toBeGreaterThan(r[3].score)
    expect(searchDocs(index, 'cache limit').map(x => x.anchor)).toEqual(['start-flags'])
    expect(searchDocs(index, 'keyb')[0]).toMatchObject({ page: 'playing', anchor: 'keyboard-shortcuts', title: 'Playing', heading: 'Keyboard shortcuts' })
    expect(searchDocs(index, 'torrents nowhere')).toEqual([])
    expect(searchDocs(index, '  ')).toEqual([])
    expect(searchDocs(index, 'the', 2)).toHaveLength(2)
    expect(searchDocs(null, 'x')).toEqual([])
  })

  it('a snippet around the first match, cut with an ellipsis', () => {
    const long = 'word '.repeat(60) + 'needle ' + 'tail '.repeat(60)
    const idx = searchIndex([{ id: 'a', title: 'A', nodes: parse('# A\n\n' + long).nodes }])
    const [hit] = searchDocs(idx, 'needle')
    expect(hit.snippet.startsWith('…')).toBe(true)
    expect(hit.snippet.endsWith('…')).toBe(true)
    expect(hit.snippet).toContain('needle')
    expect(hit.snippet.length).toBeLessThanOrEqual(142)
    const [first] = searchDocs(idx, 'a')
    expect(first.snippet.endsWith('…')).toBe(true) // matched in the title only: the text's start
  })
})

describe('docsite: elements', () => {
  const doc = { createElement: t => new El(t), createTextNode: v => ({ text: v, isText: true }) }
  const build = (src, from) => toDom(parse(src).nodes, doc, from)
  const html = el => {
    if (el.isText) return el.text
    const attrs = Object.entries(el.attrs).map(([k, v]) => ` ${k}="${v}"`).join('')
    return `<${el.tagName.toLowerCase()}${attrs}>${el.children.map(html).join('')}</${el.tagName.toLowerCase()}>`
  }
  const out = (src, from) => build(src, from).map(html).join('')

  it('headings with ids, paragraphs, emphasis, code, breaks, rules', () => {
    expect(out('# A *b*\n\n**c** `d`  \ne\n\n---')).toBe('<h1 id="a-b">A <em>b</em></h1><p><strong>c</strong> <code>d</code><br></br>e</p><hr></hr>')
  })

  it('h2 and h3 link to themselves; h1 and h4 do not', () => {
    expect(out('## Start *flags*\n\n### Windows\n\n#### deep', 'bridge')).toBe(
      '<h2 id="start-flags">Start <em>flags</em><a class="self" href="#/bridge/start-flags" aria-label="Link to the section Start flags">#</a></h2>' +
      '<h3 id="windows">Windows<a class="self" href="#/bridge/windows" aria-label="Link to the section Windows">#</a></h3><h4 id="deep">deep</h4>')
    expect(out('## Top')).toContain('href="#/README/top"')
  })

  it('code blocks keep their text and language, focusable to scroll', () => {
    expect(out('```sh\n<b>x</b>\n```')).toBe('<pre tabindex="0"><code data-lang="sh"><b>x</b></code></pre>')
    expect(build('```\n<b>x</b>\n```')[0].children[0].children[0]).toEqual(expect.objectContaining({ isText: true, text: '<b>x</b>' }))
    expect(out('    plain')).toBe('<pre tabindex="0"><code>plain</code></pre>')
  })

  it('lists: tight items hold their text, loose ones paragraphs, an ordered start', () => {
    expect(out('- a\n- b')).toBe('<ul><li>a</li><li>b</li></ul>')
    expect(out('- a\n\n- b')).toBe('<ul><li><p>a</p></li><li><p>b</p></li></ul>')
    expect(out('2. a\n   - b')).toBe('<ol start="2"><li>a<ul><li>b</li></ul></li></ol>')
    expect(out('1. a')).toBe('<ol><li>a</li></ol>')
  })

  it('quotes and notes', () => {
    expect(out('> q')).toBe('<blockquote><p>q</p></blockquote>')
    expect(out('> [!WARNING]\n> careful')).toBe('<aside class="note warning" role="note"><p class="note-h">Warning</p><p>careful</p></aside>')
  })

  it('tables in a scrolling region, alignment as data', () => {
    expect(out('| a | b |\n| - | -: |\n| 1 | 2 |')).toBe('<div class="tablewrap" tabindex="0"><table><thead><tr><th scope="col">a</th><th data-align="right" scope="col">b</th></tr></thead><tbody><tr><td>1</td><td data-align="right">2</td></tr></tbody></table></div>')
  })

  it('links: in the docs, to the app, outside (new tab, no referrer); images', () => {
    expect(out('[a](bridge.md) [b](#x) [c](../#/settings) [d](https://example.org/)', 'playing'))
      .toBe('<p><a href="#/bridge">a</a> <a href="#/playing/x">b</a> <a href="../#/settings">c</a> <a href="https://example.org/" target="_blank" rel="noopener noreferrer" class="ext">d</a></p>')
    expect(out('![shot](images/a.png)')).toBe('<p><img src="images/a.png" alt="shot" loading="lazy"></img></p>')
  })

  it('hostile text stays text: no element comes from the document\'s own markup', () => {
    const els = build('<script>alert(1)</script>\n\n[x](javascript:alert(1)) <img src=x onerror=y>\n\n# <b>h</b>')
    const all = els.flatMap(e => [e, ...e.all()])
    expect(all.map(e => e.tagName)).toEqual(['P', 'P', 'H1'])
    expect(els[1].textContent).toBe('x <img src=x onerror=y>')
  })

  it('a node it does not know is left out', () => {
    expect(toDom([{ t: 'unknown' }, { t: 'p', kids: [{ t: 'weird' }, { t: 'text', v: 'ok' }] }], doc).map(html)).toEqual(['<p>ok</p>'])
    expect(toDom(null, doc)).toEqual([])
  })

  it('a link whose target no longer maps is drawn as its text', () => {
    expect(toDom([{ t: 'p', kids: [{ t: 'a', target: { kind: 'gone' }, kids: [{ t: 'text', v: 'x' }] }] }], doc).map(html)).toEqual(['<p><span>x</span></p>'])
  })
})

describe('docsite: the header offset', () => {
  it.each([[111, '111px'], [110.2, '111px'], [0.4, '1px'], [64, '64px']])('%s', (h, want) => expect(headerOffset(h)).toBe(want))
  it.each([[0], [-5], [NaN], [Infinity], [undefined], ['x']])('none for %s', h => expect(headerOffset(h)).toBeNull())
})
