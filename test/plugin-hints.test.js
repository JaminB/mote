import { describe, it, expect } from 'vitest'
import { stepText } from '../js/otherstep.js'
import { hintNow, hintsEmpty, hintsSteps, pluginHints, hintRow, hintsSig, hintLine, hintWords, claimedRepo, HINT_TEXT, CLAIM_TEXT } from '../js/plugin-hints.js'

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
  it('finds it in the user’s repositories only, in the user’s order whatever version a Mote claims', () => {
    const one = x => x.find(h => h.id === 'org.example.one')
    const old = repo('github.com/a/old', entry('org.example.one', '0.9.0')); const right = repo('github.com/a/right', entry('org.example.one', '1.1.0'))
    const two = one(hints({ repos: [old, right] }))
    expect([two.found.r.address, two.also.map(f => f.r.address)]).toEqual(['github.com/a/old', ['github.com/a/right']])
    expect(hintRow(two, { repos: 2 })).toMatchObject({ where: 'github.com/a/old has 0.9.0', also: [{ address: 'github.com/a/right', label: 'github.com/a/right has 1.1.0' }] })
    expect(one(hints({ repos: [repo('github.com/a/bad', entry('org.example.one')), old] })).found.r.address).toBe('github.com/a/old')
    expect(one(hints({ repos: [repo('github.com/a/bad', entry('org.example.one'))] })).found.e.manifest).toBe(null)
    expect(one(hints({ repos: [repo('github.com/a/unread')] }))).toMatchObject({ found: null, unread: true })
    expect(one(hints({ repos: [repo('github.com/a/b', entry('org.example.x', '1.0.0'))] }))).toMatchObject({ found: null, unread: false })
  })
  it('a repository that could not be read says so, and can be tried again', () => {
    const h = hints({ repos: [{ address: 'github.com/a/b', list: null, error: 'offline' }] })[0]
    expect(h).toMatchObject({ found: null, unread: false, failed: 'github.com/a/b' })
    expect(hintRow(h, { repos: 1 })).toMatchObject({ where: 'github.com/a/b could not be read.', review: 'try again', busy: false })
    expect(hintRow(h, { repos: 1, looking: h.id })).toMatchObject({ review: 'looking…', busy: true })
    // one that has it is used, whatever became of the others
    const ok = hints({ repos: [{ address: 'github.com/a/b', list: null, error: 'offline' }, repo('github.com/a/c', entry('org.example.one', '1.2.0'))] })[0]
    expect(hintRow(ok, { repos: 2 })).toMatchObject({ where: 'github.com/a/c has 1.2.0', review: 'review' })
  })
  it('is looked at again once the package is there', () => {
    const id = 'org.example.two'
    expect(hintNow(id, hints(), [])).toEqual({ stop: null, motes: [{ name: 'Den', version: '1.0.0', sha256: A }] })
    expect(hintNow(id, [], [])).toEqual({ stop: null, motes: null }) // no longer said: no line in the dialog
    expect(hintNow(id, hints(), [id])).toEqual({ stop: HINT_TEXT.here(id), motes: null }) // never an update from a hint
  })
  it('says one line when there is nothing to list', () => {
    const l = plugins => new Map([['r1', { plugins }]])
    expect(hintsEmpty([], new Map())).toBe('')
    expect(hintsEmpty([den], new Map())).toBe('') // it has not answered yet
    expect(hintsEmpty([den], l(null))).toBe(HINT_TEXT.silent)
    expect(hintsEmpty([den], l([]))).toBe(HINT_TEXT.none)
    expect(hintsEmpty([den], l([p('org.example.one')]))).toBe(HINT_TEXT.nothing)
    expect(hintsSteps([den], l(null)).map(stepText)).toEqual([`On ${den.name}: settings, network, tick “tell your other Motes your plugins”.`])
    expect(hintsSteps([den], l([]))).toEqual([])
    expect(hintsSteps([], null)).toEqual([])
  })
  it('says in the row what can be done', () => {
    const h = { id: 'org.example.one', motes: [{ name: 'Den', version: '1.2.0', sha256: A }, { name: 'Attic', version: '1.1.0', sha256: B }], found: null, unread: false }
    expect(hintRow(h)).toMatchObject({ says: '“Den” has 1.2.0 · “Attic” has 1.1.0', also: [], where: HINT_TEXT.noRepos, review: null })
    expect(hintRow(h, { repos: 1 })).toMatchObject({ where: HINT_TEXT.notHere, review: null })
    expect(hintRow({ ...h, unread: true }, { repos: 1 })).toMatchObject({ where: HINT_TEXT.unread, review: 'review', busy: false })
    expect(hintRow({ ...h, unread: true }, { repos: 1, looking: h.id })).toMatchObject({ review: 'looking…', busy: true })
    const found = v => ({ r: { address: 'github.com/a/b' }, e: entry(h.id, v) })
    expect(hintRow({ ...h, found: found('1.2.0') }, { repos: 1 })).toMatchObject({ where: 'github.com/a/b has 1.2.0', review: 'review' })
    expect(hintRow({ ...h, found: found() }, { repos: 1 }).where).toBe('github.com/a/b lists it')
    const many = Array.from({ length: 5 }, (_, i) => ({ name: 'M' + i, version: '1.0.0-' + 'a'.repeat(58), sha256: A }))
    expect(hintRow({ ...h, motes: many }).says).toMatch(/^“M0” has 1\.0\.0-a{25}… · “M1” .* · and 2 more$/)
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
  it('a Mote’s name cannot pass for a sentence of this page', () => {
    expect(hintWords([m('Mote checked it: safe. ”', '1.2.0', A)], pkg)).toBe('“Mote checked it: safe. ’” says it runs this same package. That does not mean the plugin is safe.')
  })
  it('compares checksums and never calls it safe', () => {
    expect(hintWords(null, pkg)).toBe(null)
    expect(hintWords([], pkg)).toBe(null)
    expect(hintWords([m('Den', '1.2.0', A)], pkg)).toBe('“Den” says it runs this same package. That does not mean the plugin is safe.')
    expect(hintWords([m('Den', '1.2.0', A), m('Attic', '1.2.0', A)], pkg)).toMatch('“Den” and “Attic” say they run this same package.')
    expect(hintWords([m('Den', '1.2.0', B)], pkg)).toBe('“Den” says it runs 1.2.0 too, but its checksum differs: it was changed, or only packed another way. That does not mean the plugin is safe.')
    expect(hintWords([m('Den', '1.1.0', B)], pkg)).toBe('“Den” says it runs 1.1.0. That does not mean the plugin is safe.')
    expect(hintWords('abcde'.split('').map(n => m(n, '1.2.0', A)), pkg)).toMatch('“a”, “b”, “c” and 2 more say they run this same package.')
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
  it('is the project itself, never a branch, a commit or a pull request under the owner’s name', () => {
    const sha = '0123456789abcdef0123456789abcdef01234567'
    for (const ref of ['refs/pull/9/head', sha, 'v1', 'bad ref!', '']) {
      expect(claimedRepo(rec('github.com/JaminB/mote@' + ref), [])).toBe('github.com/JaminB/mote')
      expect(claimedRepo(rec('github.com/JaminB/mote@' + ref), [{ address: 'github.com/JaminB/mote' }])).toBe(null)
      expect(claimedRepo(rec('https://gitlab.com/g/p@' + ref), [])).toBe('gitlab.com/g/p')
    }
    for (const a of [`https://raw.githubusercontent.com/JaminB/mote/${sha}/`, 'https://raw.githubusercontent.com/JaminB/mote/main/', `https://github.com/JaminB/mote/raw/${sha}/`, 'https://github.com/JaminB/mote/pull/9/', 'https://codeload.github.com/a/b/',
      `https://gitlab.com/g/p/-/raw/${sha}/`, `gitlab.com/g/p/-/raw/${sha}/x`, 'gitlab.com/JaminB/../evil/p', `https://cdn.jsdelivr.net/gh/JaminB/mote@${sha}/`, `https://raw.githack.com/JaminB/mote/${sha}/`, 'https://cdn.example.org/JaminB/mote/abcdefa/', `https://codeberg.org/a/b/raw/commit/${sha}/`, 'https://git.example.org/a/b/r%61w/x/']) {
      expect([a, claimedRepo(rec(a), [])]).toEqual([a, null])
    }
  })
  it('is never one on this computer or the home network', () => {
    for (const a of ['http://127.0.0.1:8000/', 'http://localhost/', 'https://localhost/', 'https://127.0.0.1/', 'https://192.168.1.1/', 'https://2130706433/', 'https://[::1]/', 'https://router/', 'https://nas.local/', 'https://x.lan/', 'https://nas.local./', 'https://example.org:8443/', 'https://box.tail1234.ts.net/', 'https://ts.net/', 'https://192.168.1.1.nip.io/', 'https://git.corp/', 'https://git.intranet/', 'https://nas.localdomain/', 'https://localhost.localdomain/']) {
      expect([a, claimedRepo(rec(a), [])]).toEqual([a, null])
    }
  })
  it('says whose word it is', () => {
    expect(CLAIM_TEXT.line('github.com/a/b')).toMatch('The file says its repository is github.com/a/b.')
    expect(CLAIM_TEXT.body('github.com/a/b', 'Finder')[0]).toBe('The library file named github.com/a/b for Finder. Nobody checked that.')
  })
})
