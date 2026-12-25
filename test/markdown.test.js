import { describe, it, expect } from 'vitest'
import { parse, inline, linkTarget, imageTarget, splitRow, plainText, slug, titleOf, outline, headingIdsOf, MD_LIMITS, work } from '../js/markdown.js'

const one = src => parse(src).nodes
const text = v => ({ t: 'text', v })
const kinds = src => parse(src).issues.map(i => i.kind)

describe('markdown: blocks', () => {
  it.each([
    ['# Title', [{ t: 'h', level: 1, id: 'title', kids: [text('Title')] }]],
    ['### Three ###', [{ t: 'h', level: 3, id: 'three', kids: [text('Three')] }]],
    ['#', [{ t: 'h', level: 1, id: 'section', kids: [] }]],
    ['#Not a heading', [{ t: 'p', kids: [text('#Not a heading')] }]],
    ['####### seven', [{ t: 'p', kids: [text('####### seven')] }]],
    ['one\ntwo', [{ t: 'p', kids: [text('one two')] }]],
    ['one  \ntwo', [{ t: 'p', kids: [text('one'), { t: 'br' }, text('two')] }]],
    ['one\\\ntwo', [{ t: 'p', kids: [text('one'), { t: 'br' }, text('two')] }]],
    ['a\n\nb', [{ t: 'p', kids: [text('a')] }, { t: 'p', kids: [text('b')] }]],
    ['---', [{ t: 'hr' }]],
    ['* * *', [{ t: 'hr' }]],
    ['```js\nlet a = 1\n```', [{ t: 'pre', lang: 'js', text: 'let a = 1' }]],
    ['~~~\nx\n~~~~', [{ t: 'pre', lang: '', text: 'x' }]],
    ['```\nnot closed', [{ t: 'pre', lang: '', text: 'not closed' }]],
    ['  ```\n  a\n b\n  ```', [{ t: 'pre', lang: '', text: 'a\nb' }]],
    ['    code\n\n    more\n\n', [{ t: 'pre', lang: '', text: 'code\n\nmore' }]],
    ['para\n    still para', [{ t: 'p', kids: [text('para still para')] }]]
  ])('%j', (src, want) => {
    expect(one(src)).toEqual(want)
  })

  it('a paragraph ends at a heading, a fence, a quote, a rule or a bullet, and at "1." but not "2."', () => {
    expect(one('a\n# b').map(n => n.t)).toEqual(['p', 'h'])
    expect(one('a\n```\nc\n```').map(n => n.t)).toEqual(['p', 'pre'])
    expect(one('a\n> q').map(n => n.t)).toEqual(['p', 'quote'])
    expect(one('a\n- b').map(n => n.t)).toEqual(['p', 'ul'])
    expect(one('a\n1. b').map(n => n.t)).toEqual(['p', 'ol'])
    expect(one('year\n2. b').map(n => n.t)).toEqual(['p'])
    expect(one('a\n***').map(n => n.t)).toEqual(['p', 'hr'])
  })

  it('blockquotes, lazy lines, and GitHub notes', () => {
    expect(one('> a\nb')).toEqual([{ t: 'quote', note: null, kids: [{ t: 'p', kids: [text('a b')] }] }])
    expect(one('> a\n\nb').map(n => n.t)).toEqual(['quote', 'p'])
    expect(one('> [!NOTE]\n> Read this.')).toEqual([{ t: 'quote', note: 'note', kids: [{ t: 'p', kids: [text('Read this.')] }] }])
    expect(one('> [!warning]\n> Careful.')[0].note).toBe('warning')
    expect(one('> > deep')[0].kids[0]).toMatchObject({ t: 'quote', kids: [{ t: 'p' }] })
  })

  it('lists: tight, loose, ordered with a start, nested, lazy, empty items', () => {
    const tight = one('- a\n- b')[0]
    expect(tight).toEqual({ t: 'ul', start: null, tight: true, items: [{ kids: [{ t: 'p', kids: [text('a')] }] }, { kids: [{ t: 'p', kids: [text('b')] }] }] })
    expect(one('- a\n\n- b')[0].tight).toBe(false)
    expect(one('- a\n\n  more\n- b')[0].tight).toBe(false)
    expect(one('3. a\n4. b')[0]).toMatchObject({ t: 'ol', start: 3 })
    expect(one('1) a\n2) b')[0].items).toHaveLength(2)
    const nested = one('- a\n  - b\n  - c\n- d')[0]
    expect(nested.tight).toBe(true)
    expect(nested.items[0].kids[1]).toMatchObject({ t: 'ul', items: [{}, {}] })
    expect(one('1. step\n   - detail\n2. next')[0].items[0].kids[1].t).toBe('ul')
    expect(one('- a\nlazy')[0].items[0].kids).toEqual([{ t: 'p', kids: [text('a lazy')] }])
    expect(one('-\n- b')[0].items[0].kids).toEqual([])
    expect(one('- a\n* b').map(n => n.t)).toEqual(['ul', 'ul']) // another marker is another list
    expect(one('- a\n- - -')).toMatchObject([{ t: 'ul' }, { t: 'hr' }])
    expect(one('- a\n  ```\n  x\n\n  y\n  ```')[0].tight).toBe(true) // a blank line inside a fence does not loosen it
    expect(one('- a\n\n  ```\n  x\n  ```')[0].tight).toBe(false) // one between two blocks does
    expect(one('- a\n\n\n# h').map(n => n.t)).toEqual(['ul', 'h'])
  })

  it('tables: alignment, escaped bars, code with bars, short and long rows', () => {
    const t = one('| a | b | c | d |\n| --- | :-- | --: | :-: |\n| 1 | `x|y` | a \\| b |\n| 1 | 2 | 3 | 4 | 5 |')[0]
    expect(t.t).toBe('table')
    expect(t.align).toEqual([null, 'left', 'right', 'center'])
    expect(t.rows[0].map(plainText)).toEqual(['1', 'x|y', 'a | b', ''])
    expect(t.rows[1]).toHaveLength(4)
    expect(one('a | b\n-- | --\nc | d')[0].t).toBe('table')
    expect(one('a | b\n-- | -- | --').map(n => n.t)).toEqual(['p']) // columns must agree
    expect(one('| a |\n| - |\n| b |\n\nafter').map(n => n.t)).toEqual(['table', 'p'])
  })

  it('splitRow keeps a trailing escaped bar and a code span', () => {
    expect(splitRow('| a | b \\|')).toEqual(['a', 'b |'])
    expect(splitRow('`` a|b `` | c')).toEqual(['`` a|b ``', 'c'])
  })

  it('CRLF and tabs read like LF and spaces', () => {
    expect(one('# A\r\n\r\n-\tb')).toEqual(one('# A\n\n-    b'))
  })
})

describe('markdown: inline', () => {
  it.each([
    ['*em* and **strong**', [{ t: 'em', kids: [text('em')] }, text(' and '), { t: 'strong', kids: [text('strong')] }]],
    ['***both***', [{ t: 'strong', kids: [{ t: 'em', kids: [text('both')] }] }]],
    ['_em_', [{ t: 'em', kids: [text('em')] }]],
    ['snake_case_name', [text('snake_case_name')]],
    ['5 * 3 * 2', [text('5 * 3 * 2')]],
    ['**not closed', [text('**not closed')]],
    ['****', [text('****')]],
    ['`a*b*c`', [{ t: 'code', v: 'a*b*c' }]],
    ['`` a`b ``', [{ t: 'code', v: 'a`b' }]],
    ['`open', [text('`open')]],
    ['*a `*` b*', [{ t: 'em', kids: [text('a '), { t: 'code', v: '*' }, text(' b')] }]],
    ['\\*not em\\*', [text('*not em*')]],
    ['a\\b', [text('a\\b')]],
    ['[x]', [text('[x]')]],
    ['[x] (y)', [text('[x] (y)')]]
  ])('%j', (src, want) => {
    expect(inline(src)).toEqual(want)
  })

  it('links: every allowed kind, with code in the text and a title', () => {
    expect(inline('[the `bridge`](bridge.md#start-flags "title")')).toEqual([{ t: 'a', target: { kind: 'doc', page: 'bridge', anchor: 'start-flags' }, kids: [text('the '), { t: 'code', v: 'bridge' }] }])
    expect(inline('[up](#search)')[0].target).toEqual({ kind: 'anchor', anchor: 'search' })
    expect(inline('[app](../#/settings/bridge)')[0].target).toEqual({ kind: 'app', route: '#/settings/bridge' })
    expect(inline('[x](<https://example.org/a b>)')).toEqual([text('x')]) // a space is refused even inside <>
    expect(inline('<https://example.org/x>')).toEqual([{ t: 'a', target: { kind: 'ext', url: 'https://example.org/x' }, kids: [text('https://example.org/x')] }])
    expect(inline('<b>bold</b>')).toEqual([text('<b>bold</b>')])
    expect(inline('[a [b] c](README.md)')[0].kids).toEqual([text('a [b] c')])
    expect(inline('[a](x_(y).md)')).toEqual([text('a')]) // parentheses balance, then the target is refused
  })

  it('a link inside a link text stays text', () => {
    expect(inline('[a [b](c.md) d](e.md)')).toEqual([{ t: 'a', target: { kind: 'doc', page: 'e', anchor: null }, kids: [text('a [b](c.md) d')] }])
  })

  it('a refused link keeps its words and reports the target', () => {
    const issues = []
    expect(inline('[click](javascript:alert(1))', 0, issues)).toEqual([text('click')])
    expect(issues).toEqual([{ kind: 'link', line: 0, text: 'link target not allowed: javascript:alert(1)' }])
  })

  it('images: inside docs/ only', () => {
    expect(inline('![The *bridge* page](images/bridge-page.png)')).toEqual([{ t: 'img', target: { src: 'images/bridge-page.png' }, alt: 'The bridge page' }])
    const issues = []
    expect(inline('![x](https://example.org/x.png)', 0, issues)).toEqual([text('x')])
    expect(issues[0].kind).toBe('image')
  })
})

describe('markdown: link and image targets', () => {
  it.each([
    ['getting-started.md', { kind: 'doc', page: 'getting-started', anchor: null }],
    ['./bridge.md#the-log', { kind: 'doc', page: 'bridge', anchor: 'the-log' }],
    ['README.md', { kind: 'doc', page: 'README', anchor: null }],
    ['#keyboard-shortcuts', { kind: 'anchor', anchor: 'keyboard-shortcuts' }],
    ['#émission', { kind: 'anchor', anchor: 'émission' }],
    ['../', { kind: 'app', route: '#/' }],
    ['../#/search?q=sintel', { kind: 'app', route: '#/search?q=sintel' }],
    ['../PLUGINS.md', { kind: 'repo', path: 'PLUGINS.md', anchor: null }],
    ['../bridge/API.md#flags', { kind: 'repo', path: 'bridge/API.md', anchor: 'flags' }],
    ['../bridge', { kind: 'repo', path: 'bridge', anchor: null }],
    ['https://example.org/a?b=c#d', { kind: 'ext', url: 'https://example.org/a?b=c#d' }],
    ['HTTPS://EXAMPLE.ORG', { kind: 'ext', url: 'https://example.org/' }]
  ])('allows %j', (raw, want) => {
    expect(linkTarget(raw)).toEqual(want)
  })

  it.each([
    'javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,x', 'vbscript:x', 'http://example.org',
    'file:///etc/passwd', '//example.org/x', 'https://user:pw@example.org/', 'https://', 'https://exa mple.org',
    '../../etc/passwd', '../a/../b.md', '../.git/config', '/absolute.md', 'Getting-Started.md', 'a.md#Upper',
    'mailto:a@example.org', '#', '', 'getting-started.md?x', 'x\u0000.md', 'https://example.org/"x', '\\\\server\\share',
    'https://' + 'a'.repeat(MD_LIMITS.href) + '.org', '#a b', 'other.txt', '../#/x<script>'
  ])('refuses %j', raw => {
    expect(linkTarget(raw)).toBeNull()
  })

  // each of these is refused by one check alone: new URL() would accept every one of them
  it.each([
    ['https://:pw@example.org/', 'a password without a user'],
    ['https://example.org/a\\b', 'a backslash (new URL makes it a slash)'],
    ['https://example.org/a\u0001b', 'a control character (new URL escapes it)'],
    ['https://example.org/a\u007fb', 'DEL'],
    ['https://example.org/a\u0085b', 'a C1 control character']
  ])('refuses %j: %s', raw => {
    expect(new URL(raw).protocol).toBe('https:')
    expect(linkTarget(raw)).toBeNull()
  })

  it.each([
    ['images/a.png', { src: 'images/a.png' }],
    ['./images/shot-390.webp', { src: 'images/shot-390.webp' }],
    ['logo.svg', { src: 'logo.svg' }]
  ])('image %j', (raw, want) => expect(imageTarget(raw)).toEqual(want))

  it.each(['../icons/a.png', 'https://example.org/a.png', 'data:image/png;base64,AAAA', 'images/../../x.png', 'images/a.gif', '/images/a.png', 'images/sub/a.png', 'images/a.html', 'a.html', 'images/a.png.html', 'images/a.svg.js'])('refuses image %j', raw => {
    expect(imageTarget(raw)).toBeNull()
  })
})

describe('markdown: what is outside the subset is text, and reported', () => {
  it.each([
    ['<div>x</div>', 'html'],
    ['<script>alert(1)</script>', 'html'],
    ['<!-- c -->', 'html'],
    ['Title\n=====', 'setext'],
    ['Title\n---', 'setext'],
    ['[a][b]\n\n[b]: https://example.org', 'reference'],
    ['[x](data:text/html,1)', 'link'],
    ['![x](../x.png)', 'image']
  ])('%j -> %s', (src, kind) => {
    expect(kinds(src)).toContain(kind)
  })

  it('raw HTML never becomes anything but text', () => {
    const nodes = one('<img src=x onerror=alert(1)>\n\n<a href="javascript:x">y</a>')
    expect(nodes).toEqual([{ t: 'p', kids: [text('<img src=x onerror=alert(1)>')] }, { t: 'p', kids: [text('<a href="javascript:x">y</a>')] }])
  })

  it('a clean document reports nothing', () => {
    expect(parse('# A\n\nText with [a link](b.md) and `code`.\n\n- one\n- two\n\n| a | b |\n| - | - |\n| 1 | 2 |\n').issues).toEqual([])
  })
})

describe('markdown: limits', () => {
  it('refuses a document over the size cap whole, and parses one at the cap', () => {
    const r = parse('a'.repeat(MD_LIMITS.chars + 1))
    expect(r.nodes).toEqual([])
    expect(r.issues).toEqual([{ kind: 'size', line: 0, text: `longer than ${MD_LIMITS.chars} characters` }])
    expect(parse('a'.repeat(MD_LIMITS.chars)).issues).toEqual([])
  })

  it('nesting deeper than the cap becomes one paragraph of text', () => {
    const deep = '>'.repeat(MD_LIMITS.depth + 3) + ' bottom'
    const r = parse(deep)
    expect(r.issues.map(i => i.kind)).toEqual(['nesting'])
    let n = r.nodes[0]
    let level = 0
    while (n.t === 'quote') { n = n.kids[0]; level++ }
    expect(level).toBe(MD_LIMITS.depth + 1)
    expect(n).toEqual({ t: 'p', kids: [text('>> bottom')] })
    expect(parse('>'.repeat(MD_LIMITS.depth) + ' fine').issues).toEqual([])
  })

  it('lists nested past the cap, too', () => {
    const src = Array.from({ length: MD_LIMITS.depth + 2 }, (_, i) => ' '.repeat(2 * i) + '- x').join('\n')
    expect(kinds(src)).toEqual(['nesting'])
  })

  it('inline content past the depth cap stays text (emphasis closes at the nearest closer, so input alone rarely gets there)', () => {
    const issues = []
    expect(inline('*a* [b](c.md)', MD_LIMITS.depth + 1, issues, 7)).toEqual([text('*a* [b](c.md)')])
    expect(issues).toEqual([{ kind: 'nesting', line: 7, text: `emphasis nested deeper than ${MD_LIMITS.depth}` }])
    expect(inline('*a _b *c* d_ e*')).toEqual([{ t: 'em', kids: [text('a _b *c')] }, text(' d_ e*')])
  })

  it('a link\'s text longer than the cap is no link', () => {
    expect(inline('[' + 'a'.repeat(MD_LIMITS.linkText) + '](b.md)')[0].t).toBe('text')
    expect(inline('[' + 'a'.repeat(MD_LIMITS.linkText - 2) + '](b.md)')[0].t).toBe('a')
  })

  it('a table wider than the cap keeps the first columns', () => {
    const n = MD_LIMITS.cols + 2
    const src = Array(n).fill('a').join(' | ') + '\n' + Array(n).fill('-').join(' | ') + '\n' + Array(n).fill('1').join(' | ')
    const r = parse(src)
    expect(r.issues.map(i => i.kind)).toEqual(['table'])
    expect(r.nodes[0].head).toHaveLength(MD_LIMITS.cols)
    expect(r.nodes[0].rows[0]).toHaveLength(MD_LIMITS.cols)
  })

  it('pathological input stays linear enough', () => {
    const t0 = Date.now()
    parse('*'.repeat(20000) + '\n' + '['.repeat(20000) + '\n' + '`'.repeat(5000) + '\n' + '> '.repeat(5000))
    parse('a_'.repeat(30000))
    parse('*a '.repeat(30000) + '\n\n' + '_a '.repeat(30000) + '\n\n' + '**a '.repeat(20000))
    parse('`a ``b '.repeat(15000) + '\n\n' + '[a '.repeat(30000) + '\n\n' + '![a]('.repeat(15000))
    parse('- '.repeat(5000) + 'x\n' + '| a '.repeat(3000) + '|\n' + '|-'.repeat(3000) + '|')
    expect(Date.now() - t0).toBeLessThan(3000)
  })

  // Each of these was quadratic before (seconds to most of a minute at the cap): a search for "]" per "[", the
  // rest of the text copied per "[" or "<", the growing paragraph searched per line. The inline scans count their
  // steps (work.steps), so the proof does not hang on this machine's speed: the work per character is the same
  // at a quarter of the cap and at the cap, and small. The wall bound only catches a gross regression.
  const fill = (unit, n) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n)
  const HOSTILE = [
    ['[', n => fill('[', n)],
    ['[a', n => fill('[a', n)],
    ['![a', n => fill('![a', n)],
    ['a long paragraph of short lines in a list', n => fill('- a\n' + 'b\n'.repeat(n), n)],
    ['**a [', n => fill('**a [', n)],
    ['<', n => fill('<', n)],
    ['<https://a', n => fill('<https://a', n)],
    ['[a](', n => fill('[a](', n)],
    ['[a][b] ', n => fill('[a][b] ', n)],
    ['_a ', n => fill('_a ', n)],
    ['`a ``b ', n => fill('`a ``b ', n)]
  ]
  it.each(HOSTILE)('%s: linear work, at the full cap', (_, make) => {
    const perChar = n => { work.steps = 0; parse(make(n)); return work.steps / n }
    const quarter = perChar(MD_LIMITS.chars / 4)
    const t0 = Date.now()
    const full = perChar(MD_LIMITS.chars)
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(full).toBeLessThanOrEqual(3)
    expect(full).toBeLessThanOrEqual(quarter * 1.05 + 0.01)
  })
})

describe('markdown: text, ids, title, outline', () => {
  it('slug works as GitHub does', () => {
    expect(slug('Start flags')).toBe('start-flags')
    expect(slug('What is sent, to whom?')).toBe('what-is-sent-to-whom')
    expect(slug('`--cache-limit` and  more')).toBe('--cache-limit-and--more')
    expect(slug('Ça va_ok')).toBe('ça-va_ok')
  })

  it('repeated headings get -1, -2, also inside lists and quotes', () => {
    const { nodes } = parse('# A\n## Use\n## Use\n> ## Use\n- ## Use')
    expect(headingIdsOf(nodes)).toEqual(['a', 'use', 'use-1', 'use-2', 'use-3'])
  })

  it('title and outline', () => {
    const { nodes } = parse('Intro\n\n# The *bridge*\n\n## Get it\n\n### Windows\n\n#### deep\n\n## The `log`')
    expect(titleOf(nodes)).toBe('The bridge')
    expect(titleOf(parse('no title').nodes)).toBe('')
    expect(outline(nodes)).toEqual([
      { level: 2, id: 'get-it', text: 'Get it' },
      { level: 3, id: 'windows', text: 'Windows' },
      { level: 2, id: 'the-log', text: 'The log' }
    ])
  })

  it('plainText reads every node', () => {
    const { nodes } = parse('# H\n\nA *b* `c`  \nd ![alt](a.png)\n\n```\ncode\n```\n\n- x\n\n| t |\n| - |\n| u |\n\n> q\n\n---')
    expect(plainText(nodes).replace(/\s+/g, ' ').trim()).toBe('H A b c d alt code x t u q')
    expect(plainText(null)).toBe('')
  })
})
