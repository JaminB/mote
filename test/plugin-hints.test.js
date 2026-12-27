import { describe, it, expect } from 'vitest'
import { pluginHints, hintRow, hintsSig, hintLine, hintWords, claimedRepo, HINT_TEXT, CLAIM_TEXT } from '../js/plugin-hints.js'

const A = 'a'.repeat(64); const B = 'b'.repeat(64)
const p = (id, version = '1.0.0', sha256 = A) => ({ id, version, sha256 })
const den = { id: 'r1', name: 'Den' }; const attic = { id: 'r2', name: 'Attic' }
const listings = new Map([
  ['r1', { plugins: [p('org.example.two'), p('org.example.one', '1.2.0')] }],
  ['r2', { plugins: [p('org.example.one', '1.1.0', B)] }]
])
const repo = (address, ...plugins) => ({ address, list: plugins.length ? { plugins } : null })
const entry = (id, version) => ({ id, path: 'plugins/x', manifest: version ? { version } : null })

describe('plugins on your other Motes', () => {
  const hints = over => pluginHints({ remotes: [den, attic], listings, ...over })
  it('lists each once, with every Mote that says it has it', () => {
    expect(hints().map(x => [x.id, x.motes.map(m => m.name + ' ' + m.version)])).toEqual([
      ['org.example.one', ['Den 1.2.0', 'Attic 1.1.0']],
      ['org.example.two', ['Den 1.0.0']]
    ])
  })
  it('leaves out what is installed, and a Mote that said no', () => {
    expect(hints({ installed: ['org.example.one', 'org.example.two'] })).toEqual([])
    expect(hints({ status: new Map([['r1', 'revoked']]) }).map(x => x.id)).toEqual(['org.example.one'])
    expect(hints({ status: new Map([['r1', 'offline']]) })).toHaveLength(2)
    expect(pluginHints({ remotes: [den], listings: new Map([['r1', { plugins: null }]]) })).toEqual([])
    expect(pluginHints({ remotes: [den] })).toEqual([])
    expect(pluginHints({})).toEqual([])
  })
  it('finds it in the user’s repositories only, the version a Mote runs first', () => {
    const one = x => x.find(h => h.id === 'org.example.one')
    const old = repo('github.com/a/old', entry('org.example.one', '0.9.0')); const right = repo('github.com/a/right', entry('org.example.one', '1.1.0'))
    expect(one(hints({ repos: [old, right] })).found.r.address).toBe('github.com/a/right')
    expect(one(hints({ repos: [repo('github.com/a/bad', entry('org.example.one')), old] })).found.r.address).toBe('github.com/a/old')
    expect(one(hints({ repos: [repo('github.com/a/bad', entry('org.example.one'))] })).found.e.manifest).toBe(null)
    expect(one(hints({ repos: [repo('github.com/a/unread')] }))).toMatchObject({ found: null, unread: true })
    expect(one(hints({ repos: [repo('github.com/a/b', entry('org.example.x', '1.0.0'))] }))).toMatchObject({ found: null, unread: false })
  })
  it('says in the row what can be done', () => {
    const h = { id: 'org.example.one', motes: [{ name: 'Den', version: '1.2.0', sha256: A }, { name: 'Attic', version: '1.1.0', sha256: B }], found: null, unread: false }
    expect(hintRow(h)).toMatchObject({ says: 'Den has 1.2.0 · Attic has 1.1.0', where: HINT_TEXT.noRepos, review: null })
    expect(hintRow(h, { repos: 1 })).toMatchObject({ where: HINT_TEXT.notHere, review: null })
    expect(hintRow({ ...h, unread: true }, { repos: 1 })).toMatchObject({ where: HINT_TEXT.unread, review: 'review', busy: false })
    expect(hintRow({ ...h, unread: true }, { repos: 1, looking: h.id })).toMatchObject({ review: 'looking…', busy: true })
    const found = v => ({ r: { address: 'github.com/a/b' }, e: entry(h.id, v) })
    expect(hintRow({ ...h, found: found('1.2.0') }, { repos: 1 })).toMatchObject({ where: 'github.com/a/b has 1.2.0', review: 'review' })
    expect(hintRow({ ...h, found: found() }, { repos: 1 }).where).toBe('github.com/a/b lists it')
    const many = Array.from({ length: 5 }, (_, i) => ({ name: 'M' + i, version: '1.0.0-' + 'a'.repeat(58), sha256: A }))
    expect(hintRow({ ...h, motes: many }).says).toMatch(/^M0 has 1\.0\.0-a{25}… · M1 .* · and 2 more$/)
  })
  it('names a Mote without hidden characters, and one without a name', () => {
    const names = pluginHints({ remotes: [{ id: 'r1', name: 'De\u202en' }, { id: 'r2', name: '' }], listings })[0].motes.map(m => m.name)
    expect(names).toEqual(['Den', 'a Mote'])
  })
  it('is one quiet line on that Mote’s page, and changes with what is said', () => {
    expect([hintLine([]), hintLine(hints().slice(1)), hintLine(hints())]).toEqual(['', 'It has 1 plugin you do not have here.', 'It has 2 plugins you do not have here.'])
    expect(hintsSig(hints())).toBe(hintsSig(hints()))
    expect(hintsSig(hints())).not.toBe(hintsSig(hints({ repos: [repo('github.com/a/b', entry('org.example.one', '1.2.0'))] })))
  })
})

describe('the dialog’s line about a package', () => {
  const pkg = { sha256: A, manifest: { version: '1.2.0' } }
  const m = (name, version, sha256) => ({ name, version, sha256 })
  it('compares checksums and never calls it safe', () => {
    expect(hintWords(null, pkg)).toBe(null)
    expect(hintWords([], pkg)).toBe(null)
    expect(hintWords([m('Den', '1.2.0', A)], pkg)).toBe('Den says it runs this same package. That does not mean the plugin is safe.')
    expect(hintWords([m('Den', '1.2.0', A), m('Attic', '1.2.0', A)], pkg)).toMatch('Den and Attic say they run this same package.')
    expect(hintWords([m('Den', '1.2.0', B)], pkg)).toBe('Den says it runs 1.2.0 too, but its checksum differs: it was changed, or only packed another way. That does not mean the plugin is safe.')
    expect(hintWords([m('Den', '1.1.0', B)], pkg)).toBe('Den says it runs 1.1.0. That does not mean the plugin is safe.')
    expect(hintWords('abcde'.split('').map(n => m(n, '1.2.0', A)), pkg)).toMatch('a, b, c and 2 more say they run this same package.')
  })
})

describe('the repository a library file names', () => {
  const rec = address => ({ source: { kind: 'library', name: 'x.mote', address } })
  it('is offered until it is added', () => {
    expect(claimedRepo(rec('https://github.com/a/b.git'), [])).toBe('github.com/a/b')
    expect(claimedRepo(rec('github.com/A/b'), [{ address: 'github.com/a/b' }])).toBe(null)
    expect(claimedRepo(rec('https://plugins.example.org/x'), [])).toBe('https://plugins.example.org/x/')
    expect(claimedRepo({ source: { kind: 'zip', address: 'github.com/a/b' } }, [])).toBe(null)
    for (const r of [null, {}, rec(null), rec('nonsense')]) expect(claimedRepo(r, [])).toBe(null)
  })
  it('is never one on this computer or the home network', () => {
    for (const a of ['http://127.0.0.1:8000/', 'http://localhost/', 'https://localhost/', 'https://127.0.0.1/', 'https://192.168.1.1/', 'https://2130706433/', 'https://[::1]/', 'https://router/', 'https://nas.local/', 'https://x.lan/', 'https://nas.local./', 'https://example.org:8443/']) {
      expect([a, claimedRepo(rec(a), [])]).toEqual([a, null])
    }
  })
  it('says whose word it is', () => {
    expect(CLAIM_TEXT.line('github.com/a/b')).toMatch('The file says its repository is github.com/a/b.')
    expect(CLAIM_TEXT.body('github.com/a/b', 'Finder')[0]).toBe('The library file named github.com/a/b for Finder. Nobody checked that.')
  })
})
