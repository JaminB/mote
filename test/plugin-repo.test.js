import { describe, it, expect } from 'vitest'
import { borrowed, readPinned, parseRepo, checkIndex, listRepo, assemble, repoStatus, refreshRepo, SUGGESTED, INDEX_FILE } from '../js/plugin-repo.js'
import { fromFiles } from '../js/plugin-package.js'

const te = new TextEncoder()

describe('plugin-repo: addresses', () => {
  it('reads GitHub addresses with an optional ref', () => {
    expect(parseRepo('github.com/JaminB/mote')).toEqual({ kind: 'github', address: 'github.com/JaminB/mote', base: 'https://raw.githubusercontent.com/JaminB/mote/HEAD/', ref: null, commitUrl: 'https://api.github.com/repos/JaminB/mote/commits/HEAD' })
    expect(parseRepo('https://github.com/a/b.git@v1.2')).toMatchObject({ address: 'github.com/a/b@v1.2', base: 'https://raw.githubusercontent.com/a/b/v1.2/', ref: 'v1.2', commitUrl: 'https://api.github.com/repos/a/b/commits/v1.2' })
    expect(parseRepo(' www.github.com/a/b/ ')).toMatchObject({ address: 'github.com/a/b' })
    expect(parseRepo('github.com/a/b@feature/x').base).toBe('https://raw.githubusercontent.com/a/b/feature/x/')
    expect(parseRepo(SUGGESTED).kind).toBe('github')
  })
  it('reads GitLab addresses, nested groups included', () => {
    expect(parseRepo('gitlab.com/g/sub/p@main')).toEqual({ kind: 'gitlab', address: 'gitlab.com/g/sub/p@main', base: 'https://gitlab.com/g/sub/p/-/raw/main/', ref: 'main', commitUrl: null })
    expect(parseRepo('https://gitlab.com/g/p').base).toBe('https://gitlab.com/g/p/-/raw/HEAD/')
  })
  it('reads an https base, or http on this machine for development', () => {
    expect(parseRepo('https://plugins.example.org/repo')).toEqual({ kind: 'web', address: 'https://plugins.example.org/repo/', base: 'https://plugins.example.org/repo/', ref: null, commitUrl: null })
    expect(parseRepo('http://127.0.0.1:8200/').base).toBe('http://127.0.0.1:8200/')
    expect(parseRepo('http://localhost:9/x').base).toBe('http://localhost:9/x/')
  })
  it('refuses everything else', () => {
    for (const bad of ['', null, 'x'.repeat(501), 'github.com/a', 'github.com/a/b/c', 'github.com/a/b@', 'github.com/a/b@../x', 'github.com/a b/c', 'github.com/a/b@x@y',
      'gitlab.com/g/p@bad ref', 'gitlab.com/g/p q', 'http://plugins.example.org/', 'ftp://x.org/', 'https://u:p@x.org/', 'https://x.org/?q=1', 'https://x.org/#f', 'not a url']) {
      expect(parseRepo(bad), String(bad).slice(0, 40)).toBeNull()
    }
  })
})

describe('plugin-repo: the index', () => {
  it('accepts the documented shape', () => {
    expect(checkIndex({ mote: 1, name: ' Mote ', plugins: [{ id: 'org.a.b', path: 'plugins/ab/' }] })).toEqual({ name: 'Mote', plugins: [{ id: 'org.a.b', path: 'plugins/ab' }] })
  })
  it('names what is wrong', () => {
    const cases = [
      [null, 'JSON object'], [{ mote: 1, name: 'x', plugins: [], extra: 1 }, 'unknown field "extra"'], [{ mote: 2, name: 'x', plugins: [] }, '"mote" must be 1'],
      [{ mote: 1, name: '', plugins: [] }, '"name"'], [{ mote: 1, name: 'x', plugins: {} }, '"plugins" must be a list'],
      [{ mote: 1, name: 'x', plugins: Array.from({ length: 51 }, () => ({})) }, 'at most 50'],
      [{ mote: 1, name: 'x', plugins: [{ id: 'org.a.b' }] }, 'bad path'], [{ mote: 1, name: 'x', plugins: [{ id: 'org.a.b', path: 'p', x: 1 }] }, 'each plugin is'],
      [{ mote: 1, name: 'x', plugins: [{ id: 'Bad', path: 'p' }] }, 'bad plugin id'], [{ mote: 1, name: 'x', plugins: [{ id: 'org.a.b', path: '../p' }] }, 'bad path'],
      [{ mote: 1, name: 'x', plugins: [{ id: 'org.a.b', path: 'a/./b' }] }, 'bad path'], [{ mote: 1, name: 'x', plugins: [{ id: 'org.a.b', path: '/abs' }] }, 'bad path'],
      [{ mote: 1, name: 'x', plugins: [{ id: 'org.a.b', path: 'p' }, { id: 'org.a.b', path: 'q' }] }, 'twice']
    ]
    for (const [json, why] of cases) expect(() => checkIndex(json), JSON.stringify(json)?.slice(0, 60)).toThrow(why)
  })
})

// A repository served from an object of path -> content; records what was fetched.
function served (files, { fail = [] } = {}) {
  const seen = []
  const fetcher = async (url, max) => {
    seen.push([url, max])
    const path = url.replace('https://r.example/', '')
    if (fail.includes(path) || !(path in files)) throw new Error('404 ' + path)
    const v = files[path]
    return v instanceof Uint8Array ? v : te.encode(typeof v === 'string' ? v : JSON.stringify(v))
  }
  return { fetcher, seen }
}
const repo = parseRepo('https://r.example/')
const man = (id, over = {}) => ({ mote: 1, id, name: 'N', version: '1.0.0', description: 'd', author: 'a', license: 'MIT', main: 'main.js', files: ['main.js'], ...over })

describe('plugin-repo: listing and assembling', () => {
  const files = {
    [INDEX_FILE]: { mote: 1, name: 'R', plugins: [{ id: 'org.a.one', path: 'plugins/one' }, { id: 'org.a.two', path: 'plugins/two' }, { id: 'org.a.three', path: 'plugins/three' }, { id: 'org.a.four', path: 'plugins/four' }] },
    'plugins/one/plugin.json': man('org.a.one'),
    'plugins/one/main.js': 'module.exports = {}',
    'plugins/two/plugin.json': man('org.a.other'),
    'plugins/three/plugin.json': '{nope',
    'plugins/four/plugin.json': man('org.a.four', { permissions: ['cast'] })
  }
  it('lists each plugin with its manifest or what is wrong with it', async () => {
    const { fetcher } = served(files)
    const r = await listRepo(repo, fetcher)
    expect(r.name).toBe('R')
    expect(r.plugins.map(p => [p.id, p.manifest?.version ?? null, p.errors[0] ?? null])).toEqual([
      ['org.a.one', '1.0.0', null],
      ['org.a.two', null, 'its plugin.json says it is org.a.other'],
      ['org.a.three', null, 'plugin.json is not valid JSON'],
      ['org.a.four', null, expect.stringContaining('cast')]
    ])
    const missing = served({})
    await expect(listRepo(repo, missing.fetcher)).rejects.toThrow('404')
    const huge = served({ [INDEX_FILE]: new Uint8Array(300 * 1024) })
    await expect(listRepo(repo, async () => new Uint8Array(300 * 1024))).rejects.toThrow('too large')
    void huge
    await expect(listRepo(repo, served({ [INDEX_FILE]: '{' }).fetcher)).rejects.toThrow('not valid JSON')
    const gone = served({ [INDEX_FILE]: files[INDEX_FILE] })
    expect((await listRepo(repo, gone.fetcher)).plugins[0].errors[0]).toMatch('404')
  })
  it('assembles a plugin from its listed files with the same checks as a zip', async () => {
    const { fetcher, seen } = served(files)
    const r = await assemble(repo, { id: 'org.a.one', path: 'plugins/one' }, fetcher)
    expect(r.ok).toBe(true)
    expect(r.pkg.manifest.id).toBe('org.a.one')
    // the checksum another Mote names is that of the same files' zip, whichever way they came
    const own = { 'plugin.json': te.encode(JSON.stringify(files['plugins/one/plugin.json'])), 'main.js': te.encode(files['plugins/one/main.js']) }
    expect(r.pkg.sha256).toBe((await fromFiles(new Map(Object.entries(own)))).pkg.sha256)
    const other = served({ ...files, 'plugins/one/main.js': 'module.exports = { }' })
    expect((await assemble(repo, { id: 'org.a.one', path: 'plugins/one' }, other.fetcher)).pkg.sha256).not.toBe(r.pkg.sha256)
    expect(seen.map(s => s[0])).toEqual(['https://r.example/plugins/one/plugin.json', 'https://r.example/plugins/one/main.js'])
    expect((await assemble(repo, { id: 'org.a.two', path: 'plugins/two' }, fetcher)).errors[0]).toMatch('the index says org.a.two')
    expect((await assemble(repo, { id: 'org.a.three', path: 'plugins/three' }, fetcher)).errors).toEqual(['plugin.json is not valid JSON'])
    expect((await assemble(repo, { id: 'org.a.four', path: 'plugins/four' }, fetcher)).ok).toBe(false)
    const big = served({ 'p/plugin.json': man('org.a.big', { files: ['main.js', 'a.txt'] }), 'p/main.js': 'x', 'p/a.txt': new Uint8Array(9 * 1024 * 1024) })
    expect((await assemble(repo, { id: 'org.a.big', path: 'p' }, big.fetcher)).errors[0]).toMatch('larger than 8 MiB')
  })
  it('compares a repository version with the installed one', () => {
    expect(repoStatus({ version: '1.0.0' }, null)).toBe('install')
    expect(repoStatus({ version: '1.1.0' }, { version: '1.0.0' })).toBe('update')
    expect(repoStatus({ version: '1.0.0' }, { version: '1.0.0' })).toBe('installed')
    expect(repoStatus({ version: '0.9.0' }, { version: '1.0.0' })).toBe('older')
  })
})

describe('plugin-repo: refreshing a repository', () => {
  it('keeps only the newest answer: an older refresh that ends later changes nothing', async () => {
    const r = { list: null, commit: null, error: null }
    const gates = []
    const read = () => new Promise(resolve => gates.push(resolve))
    const first = refreshRepo(r, read)
    expect(r.loading).toBe(true)
    const second = refreshRepo(r, read)
    gates[1]({ list: { name: 'new' }, commit: 'n' })
    await second
    expect(r).toMatchObject({ list: { name: 'new' }, commit: 'n', error: null, loading: false })
    gates[0]({ list: { name: 'old' }, commit: 'o' })
    expect(await first).toBe(false)
    expect(r).toMatchObject({ list: { name: 'new' }, commit: 'n', error: null, loading: false })
  })
  it('a failure sets the error and clears list and commit together', async () => {
    const r = { list: { name: 'x' }, commit: 'c', error: null }
    expect(await refreshRepo(r, async () => { throw new Error('offline') })).toBe(true)
    expect(r).toMatchObject({ list: null, commit: null, error: 'offline', loading: false })
    expect(await refreshRepo(r, async () => ({ list: { name: 'y' } }))).toBe(true)
    expect(r).toMatchObject({ list: { name: 'y' }, commit: null, error: null })
  })
})

// CodeRabbit on 572b795: the commit was looked up apart from the listing, and installs read the moving ref,
// so the consent dialog could name a commit that did not supply the package
describe('plugin-repo: one commit for the listing, the package and the consent', () => {
  const sha = 'a'.repeat(40)
  const enc = o => new TextEncoder().encode(JSON.stringify(o))
  const site = (answers, asked) => async url => { asked.push(url); if (!(url in answers)) throw new Error('404 ' + url); return answers[url] }
  it('resolves the ref first, then lists (and later assembles) from that commit', async () => {
    const repo = parseRepo('github.com/a/b')
    const base = `https://raw.githubusercontent.com/a/b/${sha}/`
    const asked = []
    const r = await readPinned(repo, site({ [repo.commitUrl]: enc({ sha }), [base + INDEX_FILE]: enc({ mote: 1, name: 'B', plugins: [] }) }, asked))
    expect(r.commit).toBe(sha)
    expect(r.repo.base).toBe(base)
    expect(asked).toEqual([repo.commitUrl, base + INDEX_FILE])
  })
  it('without a verified commit nothing names one, and the ref is read as it is', async () => {
    const repo = parseRepo('github.com/a/b')
    for (const answer of [enc({ sha: 'not-a-sha' }), enc({}), new TextEncoder().encode('<html>')]) {
      const r = await readPinned(repo, site({ [repo.commitUrl]: answer, [repo.base + INDEX_FILE]: enc({ mote: 1, name: 'B', plugins: [] }) }, []))
      expect(r.commit).toBe(null)
      expect(r.repo).toBe(repo)
    }
    const web = parseRepo('https://example.org/plugins/')
    const r = await readPinned(web, site({ [web.base + INDEX_FILE]: enc({ mote: 1, name: 'W', plugins: [] }) }, []))
    expect(r).toMatchObject({ commit: null, repo: web })
  })
})

describe('borrowed: an address whose code may not be the owner’s', () => {
  it('names commits and pull requests, not branches, tags or plain addresses', () => {
    const sha = '0123456789abcdef0123456789abcdef01234567'
    for (const a of ['github.com/a/b@refs/pull/9/head', 'github.com/a/b@' + sha, 'github.com/a/b@0123abc', 'github.com/a/b@AAAAAAA', 'github.com/a/b@abcdefabcdefabcdefabcdefabcdefabcdefabcd', 'gitlab.com/a/b@refs/merge-requests/3/head', `https://raw.githubusercontent.com/a/b/${sha}/`, 'https://raw.githubusercontent.com/a/b/refs/pull/9/head/', `https://cdn.jsdelivr.net/gh/a/b@${sha}/`]) expect([a, borrowed(a)]).toEqual([a, true])
    for (const a of ['github.com/a/b', 'github.com/a/b@main', 'github.com/a/b@v1.2.0', 'github.com/a/b@refs/heads/main', 'https://raw.githubusercontent.com/a/b/refs/tags/v1/', 'https://plugins.example.org/x/', 'nonsense', null]) expect([a, borrowed(a)]).toEqual([a, false])
  })
  it('a GitLab separator or dots are no part of a project', () => {
    for (const a of ['gitlab.com/g/p/-/raw/x/y', 'gitlab.com/g/../h/p', 'github.com/../b', 'github.com/a/..']) expect([a, parseRepo(a)]).toEqual([a, null])
  })
})
