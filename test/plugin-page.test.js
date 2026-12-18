import { describe, it, expect } from 'vitest'
import { sourceText, consentModel, rowModel, searchResults, safeImage, classifyPass, nextInTorrent, sizeWords, removeModel, STATE_TEXT } from '../js/plugin-page.js'
import { validateManifest } from '../js/plugin-manifest.js'

const M = validateManifest({
  mote: 1,
  id: 'org.example.s',
  name: 'Search',
  version: '1.2.0',
  description: 'Finds things.',
  author: 'Someone',
  license: 'MIT',
  homepage: 'https://example.org',
  main: 'main.js',
  files: ['main.js'],
  permissions: ['net', 'search', 'ui'],
  hosts: ['archive.org'],
  contributes: { search: [{ id: 'items', label: 'archive' }], settings: [{ key: 'n', label: 'n', type: 'number' }] }
}).manifest

describe('plugin-page: words', () => {
  it('names sources', () => {
    expect(sourceText({ kind: 'zip', name: 'a.zip' })).toBe('zip file a.zip')
    expect(sourceText({ kind: 'zip' })).toBe('zip file')
    expect(sourceText({ kind: 'repo', address: 'github.com/a/b', commit: '0123456789abc' })).toBe('repository github.com/a/b @ 0123456')
    expect(sourceText({ kind: 'repo', address: 'github.com/a/b' })).toBe('repository github.com/a/b')
    expect(sourceText({ kind: 'disk' })).toBe('the bridge’s disk')
    expect(sourceText({ kind: 'dir', name: 'x' })).toBe('folder x')
    expect(sourceText({ kind: 'dir' })).toBe('folder ')
    expect(sourceText({ kind: '?' })).toBe('unknown source')
    expect(sourceText(null)).toBe('unknown source')
  })
  it('says everything a plugin asks for before installing it, and what is new in an update', () => {
    const c = consentModel(M, { kind: 'zip', name: 's.zip' })
    expect(c.title).toBe('install Search?')
    expect(c.facts).toEqual([['version', '1.2.0'], ['author', 'Someone'], ['license', 'MIT'], ['from', 'zip file s.zip'], ['homepage', 'https://example.org']])
    expect(c.permissions.map(p => p.id)).toEqual(['net', 'ui', 'search'])
    expect(c.permissions.every(p => !p.added)).toBe(true)
    expect(c.hosts).toEqual([{ host: 'archive.org', added: false }])
    expect(c.nothing).toBe(false)
    const u = consentModel(M, { kind: 'zip' }, { update: { permissions: ['net'], hosts: ['archive.org'] } })
    expect(u.title).toBe('update Search to 1.2.0?')
    expect(u.permissions.find(p => p.id === 'net').added).toBe(true)
    expect(u.permissions.find(p => p.id === 'ui').added).toBe(false)
    expect(u.hosts[0].added).toBe(true)
    expect(u.confirm).toBe('update')
    const bare = validateManifest({ mote: 1, id: 'a.b', name: 'B', version: '1.0.0', description: 'd', author: 'a', license: 'MIT', main: 'm.js', files: ['m.js'] }).manifest
    expect(consentModel(bare, null).nothing).toBe(true)
    expect(consentModel(bare, null).facts.map(f => f[0])).not.toContain('homepage')
  })
  it('describes a row of the plugins section', () => {
    const p = { id: M.id, state: 'crashed', reason: 'it threw', rec: { name: 'Search', version: '1.2.0', manifest: M, source: { kind: 'zip' }, enabled: true, bytes: 900 } }
    const r = rowModel(p, { usage: { bytes: 12 }, annotated: 3, repo: { status: 'update', version: '1.3.0' } })
    expect(r).toMatchObject({ name: 'Search', state: STATE_TEXT.crashed, problem: 'it threw', canRestart: true, storage: 12, package: 900, annotated: 3, update: '1.3.0', hosts: ['archive.org'] })
    expect(r.access).toHaveLength(3)
    const ok = rowModel({ ...p, state: 'weird', reason: null, rec: { ...p.rec, enabled: false, bytes: undefined } })
    expect(ok).toMatchObject({ state: 'weird', problem: null, canRestart: false, enabled: false, storage: 0, package: 0, update: null })
    expect(rowModel({ ...p, state: 'idle' }, { repo: { status: 'installed' } }).update).toBeNull()
  })
  it('sizes and the remove dialog', () => {
    expect(sizeWords(0)).toBe('0 B')
    expect(sizeWords(500)).toBe('500 B')
    expect(sizeWords(1536)).toBe('1.5 KB')
    expect(sizeWords(20 * 1024)).toBe('20 KB')
    expect(sizeWords(3 * 1024 * 1024)).toBe('3.0 MB')
    const one = removeModel({ name: 'S', version: '1', storage: 0, annotated: 1 })
    expect(one.title).toBe('remove S?')
    expect(one.notes).toMatch('1 library item ')
    expect(removeModel({ name: 'S', version: '1', storage: 0, annotated: 2 }).notes).toMatch('2 library items')
    expect(removeModel({ name: 'S', version: '1', storage: 0, annotated: 0 }).notes).toBeNull()
  })
})

describe('plugin-page: search results', () => {
  const H = 'ab'.repeat(20)
  it('keeps checked fields only', () => {
    const r = searchResults({
      more: true,
      items: [
        { title: '  A  title ', subtitle: 'by x', meta: ['1:00', 5, '  '], magnet: 'magnet:?xt=urn:btih:' + H.toUpperCase() + '&dn=x', link: 'https://archive.org/details/a', image: 'https://archive.org/services/img/a', size: 10, year: 1999, extra: 'ignored' },
        { title: 'B', magnet: 'not a magnet', link: 'javascript:alert(1)', image: 'https://evil.org/x.png', size: -1, year: 99 },
        { title: 'C', magnet: H, link: 'http://archive.org/', image: 'data:image/png;base64,AAAA' },
        { title: '' },
        'junk',
        { title: 'D', link: 'https://u:p@x.org/', image: 'data:text/html;base64,AA', meta: 'x' },
        { title: 'E', link: 'not a url', image: 'nope' }
      ]
    }, ['archive.org'])
    expect(r.more).toBe(true)
    expect(r.items[0]).toEqual({ title: 'A title', subtitle: 'by x', meta: ['1:00'], magnet: 'magnet:?xt=urn:btih:' + H.toUpperCase() + '&dn=x', hash: H, link: 'https://archive.org/details/a', image: 'https://archive.org/services/img/a', size: 10, year: 1999 })
    expect(r.items[1]).toMatchObject({ title: 'B', magnet: null, hash: null, link: null, image: null, size: null, year: null })
    expect(r.items[2]).toMatchObject({ hash: H, link: null, image: 'data:image/png;base64,AAAA' })
    expect(r.items.map(x => x.title)).toEqual(['A title', 'B', 'C', 'D', 'E'])
    expect(r.items[3]).toMatchObject({ link: null, image: null, meta: [] })
    expect(searchResults(null, []).items).toEqual([])
    expect(searchResults({ items: Array.from({ length: 50 }, () => ({ title: 'x' })) }, [], 5).items).toHaveLength(5)
    expect(safeImage(5, [])).toBeNull()
    expect(safeImage('https://u:p@archive.org/x', ['archive.org'])).toBeNull()
  })
})

describe('plugin-page: classifying and chapters', () => {
  const audio = p => ({ p, l: 1, m: { kind: 'audio' } })
  const media = { id: 'book', from: ['music'] }
  it('asks, writes claims and remembers what it saw', async () => {
    const entries = [{ h: '1', n: 'Book', files: [audio('01.mp3')] }, { h: '2', n: 'Album', files: [audio('a.mp3')] }]
    const notes = []
    let memo = null
    const deps = {
      version: '1.0.0',
      get memo () { return memo },
      call: async list => list.map(x => ({ h: x.h, kind: x.name === 'Book' ? 'book' : null })),
      annotate: (h, v) => notes.push([h, v]),
      saveMemo: m => { memo = m }
    }
    expect(await classifyPass(entries, media, deps)).toBe(1)
    expect(notes).toEqual([['1', { kind: 'book' }]])
    expect(Object.keys(memo.seen)).toEqual(['1', '2'])
    expect(await classifyPass(entries, media, deps)).toBe(0) // nothing new
  })
  it('steps through a torrent\'s audio in order', () => {
    const e = { h: 'x', files: [audio('02.mp3'), { p: 'c.jpg', m: { kind: 'image' } }, audio('01.mp3'), { p: 's.mp3', m: { kind: 'audio', sample: true } }, null] }
    const order = (a, b) => a.f.p.localeCompare(b.f.p)
    expect(nextInTorrent(e, 2, 1, order)).toEqual({ h: 'x', i: 0 })
    expect(nextInTorrent(e, 0, -1, order)).toEqual({ h: 'x', i: 2 })
    expect(nextInTorrent(e, 0, 1, order)).toBeNull()
    expect(nextInTorrent(e, 1, 1, order)).toBeNull()
    expect(nextInTorrent(null, 0, 1, order)).toBeNull()
  })
})
