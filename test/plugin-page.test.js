import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { attributionOf, fromWords, createSharing, SHARING, playerMedia, playerActions, itemActions, panelArgs, readImage, providerPageDone, providerRound, AGAIN, providerPageFailed, PROVIDER_ROWS, settingInput, pictureStore, pictureAnswer, PICTURE_PAUSE, thumbPicture, providerState, IMAGE_FETCH, imageAnswerOk, IMAGE_LIMITS, imageType, safeImage as safeImg, hostWords, reduceMagnet, reduceLink, pluginTold, carriesOwn, sourceLink, linkRules, LINK_NAME_MAX, sourceText, consentModel, doneWords, librarySource, rowModel, searchResults, safeImage, classifyPass, nextInTorrent, sizeWords, removeModel, STATE_TEXT } from '../js/plugin-page.js'
import { validateManifest } from '../js/plugin-manifest.js'
import { encodeLink, encodeShare, KNOWN_TRACKERS, parseMagnet } from '../js/codec.js'
import { toClassify } from '../js/plugin-registry.js'

const M = validateManifest({
  mote: 1,
  id: 'org.example.s',
  name: 'Finder',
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
  it('says once whose a tab is', () => {
    expect(attributionOf('free to share', 'Free to Share')).toBe(' a plugin')
    expect(attributionOf('films', 'Finder')).toBe(' films · from Finder, a plugin')
    expect([fromWords('free to share', 'Free to Share'), fromWords('films', 'Finder')]).toEqual(['a plugin', 'from Finder'])
  })
  it('names sources', () => {
    expect(sourceText({ kind: 'zip', name: 'a.zip' })).toBe('zip file a.zip')
    expect(sourceText({ kind: 'zip' })).toBe('zip file')
    expect(sourceText({ kind: 'repo', address: 'github.com/a/b', commit: '0123456789abc' })).toBe('repository github.com/a/b @ 0123456')
    expect(sourceText({ kind: 'repo', address: 'github.com/a/b' })).toBe('repository github.com/a/b')
    expect(sourceText({ kind: 'disk' })).toBe('the bridge’s disk')
    expect(sourceText({ kind: 'dir', name: 'x' })).toBe('folder x')
    expect(sourceText({ kind: 'dir' })).toBe('folder ')
    expect(sourceText({ kind: 'library', name: 'mote-library-2026-12-01.mote' })).toBe('library file mote-library-2026-12-01.mote')
    expect(sourceText({ kind: 'library' })).toBe('library file')
    expect(librarySource('b.mote', { kind: 'repo', address: 'github.com/a/b', commit: 'x' })).toEqual({ kind: 'library', name: 'b.mote', address: 'github.com/a/b' })
    expect(librarySource('b.mote', { kind: 'library', address: 'github.com/a/b' }).address).toBe('github.com/a/b')
    for (const s of [null, { kind: 'zip', name: 'p.zip' }, { kind: 'zip', address: 'github.com/a/b' }, { kind: 'repo', address: 'not one' }]) expect(librarySource('b.mote', s)).toEqual({ kind: 'library', name: 'b.mote' })
    expect(sourceText({ kind: 'library', name: 'b.mote', address: 'github.com/a/b' })).toBe('library file b.mote, said to be from repository github.com/a/b')
    expect(sourceText({ kind: '?' })).toBe('unknown source')
    expect(sourceText(null)).toBe('unknown source')
  })
  it('says everything a plugin asks for before installing it, and what is new in an update', () => {
    const c = consentModel(M, { kind: 'zip', name: 's.zip' })
    expect(c.title).toBe('install Finder?')
    expect(c.facts).toEqual([['version', '1.2.0'], ['author', 'Someone'], ['license', 'MIT'], ['from', 'zip file s.zip'], ['homepage', 'https://example.org']])
    expect(c.permissions.map(p => p.id)).toEqual(['net', 'ui', 'search'])
    expect(c.permissions.every(p => !p.added)).toBe(true)
    expect(c.hosts).toEqual([{ host: 'archive.org', added: false }])
    expect(c.nothing).toBe(false)
    expect(c.settingsNote).toBe(null)
    expect(consentModel(M, { kind: 'library', name: 'a.mote' }, { settings: true }).settingsNote).toBe('Its settings from the file are applied after it is installed.')
    expect(consentModel(M, { kind: 'library' }, { keys: { absent: 1 } }).settingsNote).toBe('It needs its key again: type it in under its settings once it is installed.')
    expect(consentModel(M, { kind: 'library' }, { settings: true, keys: { absent: 2 } }).settingsNote).toBe('Its settings from the file are applied after it is installed. It needs its keys again: type them in under its settings once it is installed.')
    expect(consentModel(M, { kind: 'library', name: 'a.mote' }).facts).toContainEqual(['from', 'library file a.mote'])
    const u = consentModel(M, { kind: 'zip' }, { update: { permissions: ['net'], hosts: ['archive.org'] } })
    expect(u.title).toBe('update Finder to 1.2.0?')
    expect(u.permissions.find(p => p.id === 'net').added).toBe(true)
    expect(u.permissions.find(p => p.id === 'ui').added).toBe(false)
    expect(u.hosts[0].added).toBe(true)
    expect(u.confirm).toBe('update')
    // an installed plugin keeps its settings unless the user chooses the file's
    const rep = { name: 'Finder', version: '1.1.0', source: { kind: 'library', name: 'mine.mote' } }
    const up = consentModel(M, { kind: 'library', name: 'a.mote' }, { settings: true, replaces: rep })
    expect(up.settingsNote).toBe(null)
    expect(up.settingsChoice).toBe('replace my settings with the ones in the file')
    expect(consentModel(M, { kind: 'library' }, { settings: false, replaces: rep }).settingsChoice).toBe(null)
    expect(consentModel(M, { kind: 'library' }, { settings: true }).settingsChoice).toBe(null)
    // a key left behind, or one that goes along to a site it did not go to before
    const say = (keys, hosts = []) => consentModel(M, { kind: 'zip' }, { replaces: { ...rep, source: { kind: 'zip' } }, update: { permissions: [], hosts }, keys }).warnings.filter(w => !/different source/.test(w))
    expect(say({ lost: 1 })).toEqual(['The key you typed in is not handed to this copy: type it in again under its settings if you trust it.'])
    expect(say({ lost: 2 }).join()).toMatch('The keys you typed in are not handed to this copy: type them in again')
    expect(say({ kept: 1 })).toEqual([])
    expect(say({ kept: 1 }, ['archive.org'])).toEqual(['It keeps the key you typed in and may send it to the new site.'])
    expect(say({ kept: 2 }, ['a.org', 'b.org'])).toEqual(['It keeps the keys you typed in and may send them to the new sites.'])
    // what the old one stored: asked about only when there is some, and off is the deletion
    expect(consentModel(M, { kind: 'zip' }, { replaces: rep })).toMatchObject({ dataChoice: null, dataNote: null })
    expect(consentModel(M, { kind: 'zip' }, { replaces: rep, data: { bytes: 2048 } })).toMatchObject({
      dataChoice: 'hand over what the old one stored (2.0 KB)',
      dataNote: 'Without it that data is deleted and cannot be brought back.',
      confirm: 'update',
      confirmDrop: 'update and delete its data'
    })
    // the long label is cut to fit a small screen
    expect(consentModel({ ...M, version: '0.0.1' }, { kind: 'zip' }, { replaces: { ...rep, version: '9.0.0' }, data: { bytes: 1 } })).toMatchObject({ confirm: 'replace with the older version', confirmDrop: 'replace and delete its data' })
    // what other Motes say of the package: passed on as it is, and nothing else changes
    const plain = consentModel(M, { kind: 'zip' })
    expect(plain.hint).toBe(null)
    expect(consentModel(M, { kind: 'zip' }, { hint: '“Den” says it runs 1.0.0.' })).toEqual({ ...plain, hint: '“Den” says it runs 1.0.0.' })
    // a commit or a pull request under somebody's address
    for (const replaces of [null, rep]) {
      expect(consentModel(M, { kind: 'repo', address: 'github.com/a/b@refs/pull/9/head' }, { replaces }).warnings[0]).toMatch('may be somebody else’s, not the owner’s')
      expect(consentModel(M, { kind: 'repo', address: 'github.com/a/b@v1' }, { replaces }).warnings.join()).not.toMatch('somebody else')
    }
    // two zips are two sources, and are called that
    const zip = { ...rep, source: { kind: 'zip', name: 'a.zip' } }
    expect(consentModel(M, { kind: 'zip', name: 'a.zip' }, { replaces: zip }).warnings.join()).toMatch('different source')
    expect(consentModel(M, { kind: 'zip' }, { replaces: zip }).confirmDrop).toBe(null)
    // from a repository, the bridge’s copy on offer: the update that keeps both
    const fromRepo = consentModel(M, { kind: 'disk' }, { replaces: { ...rep, source: { kind: 'repo', address: 'github.com/a/b' } }, data: { bytes: 1 }, keys: { lost: 1 } })
    expect(fromRepo.dataNote).toBe('Without it that data is deleted and cannot be brought back. An update from github.com/a/b keeps it.')
    expect(fromRepo.warnings.join()).toMatch('if you trust it. An update from github.com/a/b keeps it.')
    expect(consentModel(M, { kind: 'zip' }, { replaces: zip, data: { bytes: 1 }, again: true }).warnings[0]).toBe('This asks again: the plugin stored something meanwhile.')
    expect(doneWords(M, {})).toBe(`${M.name} ${M.version} installed`)
    expect(doneWords(M, { replaced: true })).toBe(`${M.name} ${M.version} updated`)
    expect(doneWords(M, { replaced: true, data: true })).toBe(`${M.name} ${M.version} updated. What the old one stored was deleted`)
    expect(doneWords(M, { replaced: true, data: true, kept: true })).toBe(`${M.name} ${M.version} updated, with what the old one stored`)
    expect(consentModel(M, { kind: 'zip' }, { replaces: rep, data: { bytes: null } }).dataChoice).toBe('hand over what the old one stored')
    // the bridge's copy may have been replaced from any paired browser: never taken for the same one
    expect(consentModel(M, { kind: 'disk' }, { replaces: { ...rep, source: { kind: 'disk' } } }).warnings.join()).toMatch('different source')
    // two library files are two sources, whatever they are called
    expect(up.warnings.join()).toMatch('different source')
    expect(consentModel(M, rep.source, { replaces: rep }).warnings.join()).toMatch('different source')
    expect(consentModel(M, { kind: 'repo', address: 'x' }, { replaces: { ...rep, source: { kind: 'repo', address: 'x' } } }).warnings).toEqual([])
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
    expect(r.retype).toBe(null)
    const asks = type => rowModel({ ...p, rec: { ...p.rec, retype: ['n', 'gone'], manifest: { ...M, contributes: { ...M.contributes, settings: [{ key: 'n', label: 'n', type }] } } } }).retype
    expect(asks('text')).toBe('needs its key again: type it in under settings')
    expect([asks('number'), asks('toggle')]).toEqual([null, null])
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
    expect(one.added).toBeNull()
    expect(removeModel({ name: 'S', version: '1', storage: 0, annotated: 0, added: 3 }).added).toBe('Also remove the 3 items it added to the library that you never played or kept')
    expect(removeModel({ name: 'S', version: '1', storage: 0, annotated: 0, added: 1 }).added).toMatch('the 1 item it')
  })
})

describe('plugin-page: how many share a torrent', () => {
  const H = 'a'.repeat(40)
  // a screen as app.js has it: drawn again at every "changed", and each drawing asks for the count
  function screen (answers) {
    const s = { facts: undefined, checks: 0, drawn: [], t: 1e12 }
    const sharing = createSharing({
      known: () => s.facts,
      check: async () => { s.checks++; const a = answers.shift(); if (a instanceof Error) throw a; s.facts = a },
      sleep: async ms => { expect(ms).toBe(SHARING.again) },
      now: () => s.t
    })
    s.draw = () => { s.drawn.push(sharing(H, s.draw)); if (s.drawn.length > 50) throw new Error('drawn for ever') }
    s.settle = () => new Promise(resolve => setTimeout(resolve, 5))
    return s
  }
  it('no tracker answers: asked twice, then the line is gone, and drawing again asks nothing', async () => {
    const s = screen([])
    s.draw(); s.draw(); await s.settle()
    expect(s.checks).toBe(2)
    expect(s.drawn).toEqual(['asking', 'asking', null])
    s.draw(); await s.settle()
    expect(s.checks).toBe(2)
    s.t += SHARING.rest
    s.draw(); await s.settle()
    expect(s.checks).toBe(4)
  })
  it('an answer, at once or the second time; also nobody and "cannot be known"', async () => {
    for (const [answers, checks, n] of [[[7], 1, 7], [[undefined, 0], 2, 0], [[null], 1, null]]) {
      const s = screen(answers)
      s.draw(); await s.settle()
      expect([s.checks, s.drawn]).toEqual([checks, ['asking', n]])
    }
  })
  it('an error leaves the line out and is not asked again', async () => {
    const s = screen([new Error('429')])
    s.draw(); await s.settle(); s.draw(); await s.settle()
    expect([s.checks, s.drawn]).toEqual([1, ['asking', null, null]])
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
    expect(r.items[0]).toEqual({ title: 'A title', subtitle: 'by x', meta: ['1:00'], magnet: 'magnet:?xt=urn:btih:' + H + '&dn=x', hash: H, link: 'https://archive.org/details/a', image: 'https://archive.org/services/img/a', size: 10, year: 1999, fields: null, resolvable: false, ownTrackers: false })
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
  it('a note the library refused is not remembered as done, so it is asked about again', async () => {
    const entries = [{ h: '1', n: 'Book', files: [audio('01.mp3')] }, { h: '2', n: 'Book', files: [audio('a.mp3')] }]
    let memo = null
    const deps = {
      version: '1.0.0',
      get memo () { return memo },
      call: async list => list.map(x => ({ h: x.h, kind: 'book' })),
      annotate: h => h !== '2', // the library is full for item 2 (too many plugins left notes)
      saveMemo: m => { memo = m }
    }
    expect(await classifyPass(entries, media, deps)).toBe(1)
    expect(Object.keys(memo.seen)).toEqual(['1'])
    deps.annotate = () => { throw new Error('no') }
    expect(await classifyPass(entries, media, deps)).toBe(0)
    expect(Object.keys(memo.seen)).toEqual(['1'])
  })
  it('remembers an entry as it was sent, not as it became while the plugin was thinking', async () => {
    const e = { h: '1', n: 'Album', files: [audio('01.mp3')] }
    let memo = null
    const deps = {
      version: '1.0.0',
      get memo () { return memo },
      call: async list => { e.n = 'Audiobook'; return list.map(x => ({ h: x.h, kind: null })) }, // renamed meanwhile
      annotate: () => true,
      saveMemo: m => { memo = m }
    }
    await classifyPass([e], media, deps)
    expect(toClassify([e], media, memo, '1.0.0').map(x => x.h)).toEqual(['1']) // still to be asked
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

describe('plugin-page: links from plugins are reduced to hash, name and known trackers', () => {
  const HX = 'b'.repeat(40)
  const evil = 'magnet:?xt=urn:btih:' + HX + '&dn=' + encodeURIComponent('Name\u202e\u200bthing') +
    '&tr=' + encodeURIComponent('wss://evil.example/a?d=stolen') + '&tr=' + encodeURIComponent('http://192.168.1.1/announce') +
    '&tr=' + encodeURIComponent(KNOWN_TRACKERS[5]) + '&tr=' + encodeURIComponent(KNOWN_TRACKERS[0] + '/') +
    '&ws=' + encodeURIComponent('https://evil.example/seed/') + '&xs=' + encodeURIComponent('https://evil.example/x.torrent') +
    '&as=' + encodeURIComponent('https://evil.example/a') + '&x.pe=10.0.0.1:6881&kt=k&mt=' + encodeURIComponent('https://evil.example/m')
  it('drops every tracker not in KNOWN_TRACKERS and every other address-bearing parameter', () => {
    const r = reduceMagnet(evil)
    expect(r.hash).toBe(HX)
    expect(r.trackers).toEqual([KNOWN_TRACKERS[5], KNOWN_TRACKERS[0]])
    expect(r.name).toBe('Name thing')
    expect(r.magnet).not.toMatch(/evil|192\.168|10\.0\.0|ws=|xs=|as=|x\.pe|mt=/)
    expect(parseMagnet(r.magnet)).toEqual({ hash: HX, name: 'Name thing', trackers: [KNOWN_TRACKERS[5], KNOWN_TRACKERS[0]], webseeds: [], part: true }) // some were left out
    expect(reduceMagnet(r.magnet)).toMatchObject({ part: true }) // and that is not lost on the way
    expect(pluginTold(r)).toBe('part')
    // that it names public ones only says nothing: it may have put them there itself
    const known = 'magnet:?xt=urn:btih:' + HX + '&tr=' + encodeURIComponent(KNOWN_TRACKERS[0])
    for (const m of [known, known + '&x.mote=all', HX]) expect(pluginTold(reduceMagnet(m))).toBe('')
    const own = reduceMagnet('magnet:?xt=urn:btih:' + HX + '&tr=' + encodeURIComponent('https://tracker.example.org/announce'), { hosts: ['tracker.example.org'], trackers: true })
    expect([carriesOwn(own), own.part, pluginTold(own)]).toEqual([true, undefined, 'part'])
    const app = readFileSync('js/app.js', 'utf8')
    expect(app.match(/noteTold\([^;\n]*pluginTold\(/g)).toHaveLength(2) // added, and opened
    expect(reduceMagnet('magnet:?xt=urn:btih:' + HX + '&tr=' + encodeURIComponent(KNOWN_TRACKERS[0]))).not.toHaveProperty('part')
  })
  it('caps the name and accepts a bare info-hash; refuses anything else', () => {
    expect(reduceMagnet('magnet:?xt=urn:btih:' + HX + '&dn=' + 'n'.repeat(500)).name).toHaveLength(LINK_NAME_MAX)
    expect(reduceMagnet(HX.toUpperCase())).toMatchObject({ hash: HX, name: '', trackers: [], magnet: 'magnet:?xt=urn:btih:' + HX })
    for (const x of ['https://evil.example/', 'magnet:?dn=x', 5, null, 'magnet:?xt=urn:btih:' + HX + 'x'.repeat(9000)]) expect(reduceMagnet(x)).toBe(null)
  })
  it('decodes share links (current and old) and applies the same rule', async () => {
    const code = encodeLink({ hash: HX, name: 'S', trackers: ['wss://evil.example/t', KNOWN_TRACKERS[6]] })
    expect(await reduceLink('https://jaminb.github.io/mote/#' + code)).toMatchObject({ hash: HX, name: 'S', trackers: [KNOWN_TRACKERS[6]] })
    expect(await reduceLink('#' + code)).toMatchObject({ hash: HX })
    const old = await encodeShare({ hash: HX, name: 'O', trackers: ['udp://evil.example:1/x'] })
    expect(await reduceLink('https://x/#m=' + old)).toMatchObject({ hash: HX, name: 'O', trackers: [] })
    expect(await reduceLink(evil)).toMatchObject({ hash: HX })
    expect(await reduceLink('#m=@@@')).toBe(null)
    expect(await reduceLink('https://example.org/page')).toBe(null)
    expect(await reduceLink(7)).toBe(null)
  })
  it('search results carry only the reduced magnet', () => {
    const r = searchResults({ items: [{ title: 't', magnet: evil }] }, [])
    expect(r.items[0].magnet).toBe(reduceMagnet(evil).magnet)
  })
})

describe('plugin-page: the update dialog says what it replaces', () => {
  const m = validateManifest({ mote: 1, id: 'org.a.x', name: 'X', version: '1.0.0', description: 'd', author: 'a', license: 'MIT', main: 'm.js', files: ['m.js'], permissions: ['net'], hosts: ['*.example.org'], contributes: {} }).manifest
  it('names the installed copy and flags a downgrade or another source', () => {
    const same = consentModel(m, { kind: 'repo', address: 'github.com/a/b' }, { replaces: { name: 'X', version: '0.9.0', source: { kind: 'repo', address: 'github.com/a/b' } } })
    expect(same.facts).toContainEqual(['replaces', 'X 0.9.0, from repository github.com/a/b'])
    expect(same.warnings).toEqual([])
    expect(same.confirm).toBe('update')
    const down = consentModel(m, { kind: 'zip', name: 'x.zip' }, { replaces: { name: 'X', version: '2.0.0', source: { kind: 'repo', address: 'github.com/a/b' } } })
    expect(down.warnings).toEqual(['This is an older version (1.0.0) than the one installed (2.0.0).', 'This copy comes from a different source than the installed one.'])
    expect(down.confirm).toBe('replace with the older version')
    expect(consentModel(m, { kind: 'zip' }).warnings).toEqual([])
  })
  it('says what a wildcard host covers, and bounds source names', () => {
    expect(consentModel(m, null).hosts).toEqual([{ host: 'every site under example.org', added: false }])
    expect(hostWords('archive.org')).toBe('archive.org')
    expect(sourceText({ kind: 'zip', name: 'a\u202eb' + 'x'.repeat(300) })).toHaveLength('zip file '.length + 100)
  })
})

describe('plugin-page: pictures', () => {
  it('raster types only, default port only', () => {
    for (const t of ['image/png', 'image/jpeg', 'IMAGE/WEBP', 'image/gif; charset=x']) expect(imageType(t), t).toBe(true)
    for (const t of ['image/svg+xml', 'text/html', '', null, 'image/png2']) expect(imageType(t), String(t)).toBe(false)
    expect(safeImg('https://archive.org:444/x.png', ['archive.org'])).toBe(null)
    expect(safeImg('https://archive.org/x.png', ['archive.org'])).toBe('https://archive.org/x.png')
  })
})

// The trackers permission: trackers on the plugin's own declared hosts may stay in its links
describe('plugin-page: a plugin\'s own trackers, with the trackers permission', () => {
  const H = 'f3f6bb15e1fd25d70cd8fa0771985134f6293003'
  const own = { hosts: ['archive.org', '*.archive.org'], trackers: true }
  const mag = (...tr) => 'magnet:?xt=urn:btih:' + H + '&dn=x' + tr.map(t => '&tr=' + encodeURIComponent(t)).join('') + '&ws=' + encodeURIComponent('https://archive.org/download/')
  it('keeps trackers on its declared hosts (http, https, udp, wss), at most 4, and drops web seeds', () => {
    const r = reduceMagnet(mag('http://bt1.archive.org:6969/announce', 'udp://bt2.archive.org:6969', 'https://ia.archive.org/a', 'wss://w.archive.org', 'http://bt9.archive.org/announce'), own)
    expect(r.trackers).toEqual(['http://bt1.archive.org:6969/announce', 'udp://bt2.archive.org:6969', 'https://ia.archive.org/a', 'wss://w.archive.org'])
    expect(r.magnet).not.toMatch('ws=')
    expect(r.magnet).toMatch('tr=' + encodeURIComponent('http://bt1.archive.org:6969/announce'))
  })
  it('drops trackers off its hosts, on IP literals, with other schemes or credentials, and every one without the permission', () => {
    const bad = ['http://evil.example/announce', 'http://127.0.0.1:6969/announce', 'http://[::1]/a', 'ws://bt1.archive.org/a', 'ftp://bt1.archive.org/a', 'http://u:p@bt1.archive.org/a', 'http://archive.org.evil.example/a', 'not a url']
    expect(reduceMagnet(mag(...bad), own).trackers).toEqual([])
    expect(reduceMagnet(mag('http://bt1.archive.org:6969/announce'), { hosts: own.hosts, trackers: false }).trackers).toEqual([])
    expect(reduceMagnet(mag('http://bt1.archive.org:6969/announce')).trackers).toEqual([])
  })
  it('keeps Mote\'s own public trackers either way, and applies the same rule to share links', async () => {
    const r = reduceMagnet(mag(KNOWN_TRACKERS[0], 'http://bt1.archive.org:6969/announce'), own)
    expect(r.trackers).toEqual([KNOWN_TRACKERS[0], 'http://bt1.archive.org:6969/announce'])
    const link = 'https://x.example/#' + encodeLink({ hash: H, name: '', trackers: ['http://bt1.archive.org:6969/announce', 'http://evil.example/a'] })
    expect((await reduceLink(link, own))?.trackers).toEqual(['http://bt1.archive.org:6969/announce'])
    expect((await reduceLink(link))?.trackers).toEqual([])
  })
  // security review #6: a declared name may point anywhere, so what a tracker address can say is narrowed
  it('keeps only plain addresses: DNS-shaped host, no query, fragment or escapes, a short path, no low ports', () => {
    const bad = ['udp://evil.com%2f.archive.org:1337/announce', 'http://bt1.archive.org:8080/apply.cgi?x=1', 'http://bt1.archive.org:22/announce', 'http://bt1.archive.org/announce#x', 'udp://X.ARCHIVE.ORG./a', 'udp://bt1.archive.org:6969/other', 'http://bt1.archive.org/' + 'a'.repeat(70), 'http://bt1.archive.org/a%2e%2e', 'http://bt_1.archive.org/announce', 'http://bt1.archive.org:0/announce']
    for (const t of bad) expect(reduceMagnet(mag(t), own).trackers, t).toEqual([])
    const good = ['http://bt1.archive.org:6969/announce', 'udp://bt2.archive.org:6969/announce', 'http://bt3.archive.org/announce', 'https://bt4.archive.org:443/a/b-c_d.e~f']
    expect(reduceMagnet(mag(...good), own).trackers).toEqual(good)
  })
  it('search results follow the same rule', () => {
    const raw = { items: [{ title: 't', magnet: mag('http://bt1.archive.org:6969/announce', 'http://evil.example/a') }] }
    expect(parseMagnet(searchResults(raw, own.hosts, 30, own).items[0].magnet).trackers).toEqual(['http://bt1.archive.org:6969/announce'])
    expect(parseMagnet(searchResults(raw, own.hosts).items[0].magnet).trackers).toEqual([])
  })
  it('a result whose link keeps its own trackers says so (stream health never asks about it); Mote\'s own do not count', () => {
    const raw = { items: [{ title: 't', magnet: mag('http://bt1.archive.org:6969/announce') }, { title: 'u', magnet: mag(KNOWN_TRACKERS[0]) }, { title: 'v' }] }
    expect(searchResults(raw, own.hosts, 30, own).items.map(x => x.ownTrackers)).toEqual([true, false, false])
    expect(searchResults(raw, own.hosts).items.map(x => x.ownTrackers)).toEqual([false, false, false]) // without the permission none stays
  })
})

// A source definition's `trackers` field goes through the same reduceMagnet rule as every plugin link
describe('plugin-page: links of source results (sourceLink)', () => {
  const H = 'e'.repeat(40)
  const own = linkRules({ hosts: ['archive.org', '*.archive.org'], permissions: ['net', 'search', 'trackers'] })
  const IA = ['http://bt1.archive.org:6969/announce', 'http://bt2.archive.org:6969/announce']
  it('keeps the definition\'s trackers with the permission, on its declared hosts, and the title as the name', () => {
    const r = sourceLink({ infoHash: H, title: 'Night of the Living Dead', trackers: IA }, own)
    expect(r).toMatchObject({ hash: H, name: 'Night of the Living Dead', trackers: IA })
    expect(parseMagnet(r.magnet).trackers).toEqual(IA)
  })
  it('drops them without the permission, off the declared hosts, on IP literals or with credentials', () => {
    const none = linkRules({ hosts: ['archive.org', '*.archive.org'], permissions: ['net', 'search'] })
    expect(sourceLink({ infoHash: H, trackers: IA }, none).trackers).toEqual([])
    expect(sourceLink({ infoHash: H, trackers: IA }).trackers).toEqual([])
    const bad = ['http://evil.example/announce', 'http://127.0.0.1:6969/announce', 'http://u:p@bt1.archive.org/a', 'ftp://bt1.archive.org/a']
    expect(sourceLink({ infoHash: H, trackers: bad }, own).trackers).toEqual([])
  })
  it('keeps at most 4 of its own, besides Mote\'s public trackers', () => {
    const many = Array.from({ length: 7 }, (_, i) => `udp://t${i}.archive.org:6969`)
    const r = sourceLink({ infoHash: H, trackers: [KNOWN_TRACKERS[0], ...many] }, own)
    expect(r.trackers).toEqual([KNOWN_TRACKERS[0], ...many.slice(0, 4)])
  })
  it('needs an info-hash; no trackers is a plain hash link', () => {
    expect(sourceLink({ title: 'x', trackers: IA }, own)).toBe(null)
    expect(sourceLink(null, own)).toBe(null)
    expect(sourceLink({ infoHash: H }, own)).toMatchObject({ hash: H, name: '', trackers: [], magnet: 'magnet:?xt=urn:btih:' + H })
  })
  it('search results of standard fields carry the kept trackers in their magnet', () => {
    const raw = { items: [{ fields: { title: 'Night of the Living Dead', infoHash: H, trackers: [...IA, 'http://evil.example/a'] } }] }
    expect(parseMagnet(searchResults(raw, ['archive.org', '*.archive.org'], 30, own).items[0].magnet).trackers).toEqual(IA)
    expect(parseMagnet(searchResults(raw, ['archive.org', '*.archive.org']).items[0].magnet).trackers).toEqual([])
  })
})

describe('plugin-page: pictures the page fetches itself', () => {
  it('sends no cookies or referrer and follows no redirect', () => {
    expect(IMAGE_FETCH).toEqual({ credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', mode: 'cors' })
    expect(Object.isFrozen(IMAGE_FETCH)).toBe(true)
  })
  it('shows only a 200 image within the size limit', () => {
    expect(imageAnswerOk(200, 'image/png', 10)).toBe(true)
    expect(imageAnswerOk(200, 'image/jpeg; charset=x', IMAGE_LIMITS.bytes)).toBe(true)
    expect(imageAnswerOk(200, 'image/png', IMAGE_LIMITS.bytes + 1)).toBe(false)
    expect(imageAnswerOk(200, 'image/svg+xml', 10)).toBe(false)
    expect(imageAnswerOk(200, 'text/html', 10)).toBe(false)
    expect(imageAnswerOk(206, 'image/png', 10)).toBe(false)
  })
})

describe('plugin-page: a provider\'s section', () => {
  it('offers "more" after an empty page when the provider says there are more', () => {
    expect(providerState(undefined)).toBe('searching')
    expect(providerState({ pages: [], again: 2000 })).toBe('searching') // answers still come
    expect(providerState({ pages: [], notice: 'off' })).toBe('notice'); expect(providerState({ pages: [{}], notice: 'off', again: 2000 })).toBe('list')
    expect(providerState({ loading: true, pages: [] })).toBe('searching')
    expect(providerState({ err: 'down', pages: [] })).toBe('error')
    expect(providerState({ pages: [], more: false })).toBe('empty')
    expect(providerState({ pages: [], more: true })).toBe('list')
    expect(providerState({ pages: [{}], more: false })).toBe('list')
    expect(providerState({ loading: true, pages: [{}] })).toBe('list')
  })
  // CodeRabbit on 572b795: a page of 50 lost rows 31-50; a stopped search was kept as an error; an
  // error after an empty page with more hid the button that retries it
  it('keeps the whole page a provider gives (up to the page limit), within the cap for one search', () => {
    expect(PROVIDER_ROWS).toBeGreaterThanOrEqual(100)
    const rec = { pages: [], more: false, page: 0, err: 'old', loading: true }
    providerPageDone(rec, { items: Array.from({ length: 50 }, (_, i) => ({ title: 't' + i })), more: true }, 1)
    expect(rec).toMatchObject({ more: true, page: 1, err: null })
    expect(rec.pages).toHaveLength(50)
    for (let p = 2; p < 9; p++) providerPageDone(rec, { items: Array.from({ length: 50 }, () => ({})), more: true }, p)
    expect(rec.pages).toHaveLength(300)
    expect(rec.more).toBe(false)
  })
  it('a stopped search is not an error: a first page is forgotten (asked again on return), a later one can be asked again', () => {
    const stopped = Object.assign(new Error('the search was stopped'), { stopped: true })
    expect(providerPageFailed({ pages: [], more: false, page: 0 }, stopped, 1)).toBe('forget')
    const rec = { pages: [{}], more: true, page: 1, err: null }
    expect(providerPageFailed(rec, stopped, 2)).toBe('keep')
    expect(rec).toMatchObject({ err: null, more: true, page: 1 })
    expect(providerPageFailed(rec, new Error('down'), 2)).toBe('keep')
    expect(rec.err).toBe('down')
    const empty = { pages: [], more: true, page: 1, err: 'down' }
    expect(providerState(empty)).toBe('list') // the error shows with the button that retries page 2
    expect(providerState({ pages: [], more: false, err: 'down' })).toBe('error')
  })
})

describe('plugin-page: pictures of a plugin screen', () => {
  const store = max => {
    const t = { asked: [], revoked: [], waiting: new Map(), time: 1000 }
    t.p = pictureStore(u => t.revoked.push(u), { ...(max ? { max } : {}), now: () => t.time })
    t.get = (a, load) => t.p.get(a, load || (async () => { t.asked.push(a); return 'blob:' + a }))
    // an answer that comes when the test says
    t.slow = a => t.get(a, () => { t.asked.push(a); return new Promise(resolve => t.waiting.set(a, resolve)) })
    t.draw = (owner, all, get = t.get) => { t.p.begin(owner); const got = all.map(a => get(a)); t.p.end(); return Promise.all(got) }
    return t
  }
  const eleven = Array.from({ length: 11 }, (_, i) => 'p' + i)
  it('a tab drawn three times asks for each of its pictures once, and frees none', async () => {
    const t = store()
    const first = await t.draw('a/tab', eleven)
    expect(first).toEqual(eleven.map(a => 'blob:' + a))
    expect(await t.draw('a/tab', eleven)).toEqual(first)
    await t.draw('a/tab', [...eleven, 'more'])
    expect(t.asked).toEqual([...eleven, 'more'])
    expect(t.revoked).toEqual([])
  })
  it('drawn again before the first answers came: still one request each, and both drawings get the picture', async () => {
    const t = store()
    const one = t.draw('a/tab', ['x'], t.slow)
    const two = t.draw('a/tab', ['x'], t.slow)
    t.waiting.get('x')('blob:x')
    expect([await one, await two]).toEqual([['blob:x'], ['blob:x']])
    expect(t.asked).toEqual(['x'])
  })
  it('closing the tab, or another one, frees the pictures; one still on its way is turned away', async () => {
    const t = store()
    await t.draw('a/tab', ['x', 'y'])
    const late = t.slow('z')
    await t.draw('b/tab', ['x'])
    expect(t.revoked).toEqual(['blob:x', 'blob:y'])
    t.waiting.get('z')('blob:z')
    expect(await late).toBe(null)
    expect(t.revoked).toEqual(['blob:x', 'blob:y', 'blob:z'])
    t.p.clear()
    expect([t.revoked.at(-1), t.p.size()]).toEqual(['blob:x', 0])
    await t.draw('b/tab', ['x'])
    expect(t.asked).toEqual(['x', 'y', 'z', 'x', 'x'])
  })
  it('an answer without a picture is not asked for again; a fetch that failed is, by the next drawing', async () => {
    const t = store()
    const none = vi.fn(async () => null)
    const fails = vi.fn(async () => { throw new Error('timeout') })
    for (let i = 0; i < 2; i++) {
      t.p.begin()
      expect(await t.get('none', none)).toBe(null)
      await expect(t.get('fails', fails)).rejects.toThrow('timeout')
      t.time += PICTURE_PAUSE
    }
    expect([none.mock.calls.length, fails.mock.calls.length, t.p.size()]).toEqual([1, 2, 2])
  })
  it('a site that answers 503 is asked again after the pause, not within it, and its picture shows', async () => {
    for (const bridge of [false, true]) {
      const t = store()
      const answers = [503, 200]
      const answer = status => {
        const body = status === 200 ? new Uint8Array([1, 2]) : 'busy'
        return bridge
          ? new Response(body, { headers: { 'x-mote-status': String(status), 'x-mote-content-type': 'image/png' } })
          : new Response(body, { status, headers: { 'content-type': 'image/png' } })
      }
      const load = vi.fn(async () => (await pictureAnswer(answer(answers.shift()), { bridge })) && 'blob:x')
      const draw = () => { t.p.begin('a/tab'); const got = t.get('x', load); t.p.end(); return got }
      await expect(draw()).rejects.toThrow('answered 503')
      t.time += PICTURE_PAUSE - 1
      await expect(draw()).rejects.toThrow('answered 503')
      expect(load).toHaveBeenCalledTimes(1)
      t.time += 1
      expect(await draw()).toBe('blob:x')
      expect(await draw()).toBe('blob:x')
      expect(load).toHaveBeenCalledTimes(2)
    }
  })
  it('busy or down is a failure, not found is an answer', async () => {
    const png = { 'content-type': 'image/png' }
    for (const status of [408, 429, 500, 502, 503]) await expect(pictureAnswer(new Response('x', { status, headers: png }))).rejects.toThrow('answered ' + status)
    for (const status of [403, 404, 410]) expect(await pictureAnswer(new Response('x', { status, headers: png }))).toBe(null)
    expect(await pictureAnswer(new Response('x', { headers: { 'content-type': 'text/html' } }))).toBe(null)
    // the bridge itself could not reach the site
    await expect(pictureAnswer(new Response('{}', { status: 502 }), { bridge: true })).rejects.toThrow('answered 502')
  })
  it('a failure that comes after the tab was closed does not drop what the next one holds', async () => {
    const t = store()
    let fail
    const old = t.get('x', () => new Promise((resolve, reject) => { fail = reject }))
    await t.draw('b/tab', ['x'])
    fail(new Error('timeout'))
    await expect(old).rejects.toThrow('timeout')
    expect(t.p.size()).toBe(1)
  })
  it('holds a limited number: the longest unused goes first, none of the present drawing', async () => {
    const t = store(3)
    await t.draw('a/tab', ['1', '2', '3'])
    await t.draw('a/tab', ['1', '4'])
    expect(t.revoked).toEqual(['blob:2'])
    await t.draw('a/tab', ['5', '6', '7', '8']) // more than are held: all of them stay
    expect(t.revoked).toEqual(['blob:2', 'blob:3', 'blob:1', 'blob:4'])
    expect(t.p.size()).toBe(4)
    // a picture of this drawing that is asked for late is not given up for one asked for early
    const u = store(2)
    await u.draw('a/tab', ['1', '2'])
    await u.draw('a/tab', ['3', '1'])
    expect([u.asked, u.revoked]).toEqual([['1', '2', '3'], ['blob:2']])
    expect(pictureStore(() => {}).size()).toBe(0)
  })
})

describe('plugin-page: library pictures in a plugin screen', () => {
  it('gives a loaded picture, says when none exists, and names the ones not loaded yet', () => {
    const cache = new Map([['aa:1', 'data:x'], ['bb', null]])
    const cached = k => cache.get(k)
    expect(thumbPicture('aa:1', cached)).toEqual({ url: 'data:x', cold: null })
    expect(thumbPicture('aa:01', cached)).toEqual({ url: 'data:x', cold: null }) // the index as a number (CodeRabbit on 572b795)
    expect(thumbPicture('bb', cached)).toEqual({ url: null, cold: null })
    expect(thumbPicture('cc:2', cached)).toEqual({ url: null, cold: 'cc:2' }) // not read from IndexedDB yet
    expect(thumbPicture('cc', cached)).toEqual({ url: null, cold: 'cc' })
  })
})

describe('plugin-page: a setting\'s input', () => {
  it('a number setting takes any number (the host accepts 1.5), a text setting is text', () => {
    expect(settingInput({ type: 'number' })).toEqual({ type: 'number', step: 'any' })
    expect(settingInput({ type: 'text' })).toEqual({ type: 'text', step: null })
    expect(settingInput({ type: 'text', secret: true })).toEqual({ type: 'password', step: null, autocomplete: 'new-password' })
  })
})

// CodeRabbit on 572b795: with no Content-Length the whole answer was buffered before the size check
describe('plugin-page: reading a picture', () => {
  const streamOf = (n, onPull) => new ReadableStream({ pull (c) { onPull(); c.enqueue(new Uint8Array(64 * 1024)); if (--n <= 0) c.close() } })
  it('reads at most the limit (plus one chunk) of an answer without a length, and refuses it', async () => {
    let pulled = 0
    const res = new Response(streamOf(1000, () => pulled++), { status: 200, headers: { 'content-type': 'image/png' } })
    expect(await readImage(res)).toBe(null)
    expect(pulled * 64 * 1024).toBeLessThanOrEqual(IMAGE_LIMITS.bytes + 3 * 64 * 1024)
  })
  it('refuses a wrong status or type before reading, keeps a picture within the limit', async () => {
    let pulled = 0
    expect(await readImage(new Response(streamOf(2, () => pulled++), { status: 404, headers: { 'content-type': 'image/png' } }))).toBe(null)
    expect(await readImage(new Response(streamOf(2, () => pulled++), { status: 200, headers: { 'content-type': 'text/html' } }))).toBe(null)
    expect(pulled).toBeLessThanOrEqual(2)
    const ok = await readImage(new Response(new Uint8Array(1000), { status: 200, headers: { 'content-type': 'image/jpeg; x=1' } }))
    expect(ok.bytes.length).toBe(1000)
    expect(ok.type).toBe('image/jpeg')
    expect(await readImage(new Response(new Uint8Array(IMAGE_LIMITS.bytes), { status: 200, headers: { 'content-type': 'image/png' } }))).not.toBe(null)
    expect(await readImage(new Response('x', { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(IMAGE_LIMITS.bytes + 1) } }))).toBe(null)
  })
})

describe('plugin-page: a link from a name with a broken character', () => {
  it('mends the name and keeps the link (CodeRabbit on 572b795)', () => {
    const l = sourceLink({ infoHash: 'c'.repeat(40), title: 'a'.repeat(199) + '\uD83D', trackers: [] }, { hosts: [], trackers: false })
    expect(l.hash).toBe('c'.repeat(40))
    expect(l.magnet).toMatch('dn=')
  })
})

describe('plugin-page: the player panel', () => {
  it('offers buttons only on a video', () => {
    const a = { id: 'a', on: 'player' }
    const contrib = { actions: [{ id: 't', on: 'torrent' }, a] }
    expect(playerActions(contrib, 'video')).toEqual([a])
    expect(playerActions(contrib, 'image')).toEqual([])
  })
  it('offers buttons on a film or a show page, never for one only another Mote holds', () => {
    const a = { id: 'a', on: 'item' }
    const contrib = { actions: [{ id: 't', on: 'torrent' }, { id: 'p', on: 'player' }, a] }
    expect(itemActions(contrib, false)).toEqual([a])
    expect(itemActions(contrib, true)).toEqual([])
    expect(playerActions(contrib, 'video').map(x => x.id)).toEqual(['p'])
  })
  it('tells a panel where it was opened and about which file', () => {
    const e = { n: 'Sintel', files: [{ p: 'Sintel.2010.mkv', l: 9, m: { type: 'movie', title: 'Sintel', year: 2010 } }] }
    const showing = { label: 'x', offset: 0 }
    const p = { id: 'facts', h: 'a'.repeat(40), i: 0, at: 'player', root: {}, pid: 'x', opened: 3 }
    // opened: which opening this is, the same for every drawing and press of it
    expect(panelArgs(p, e, showing)).toEqual({ panel: 'facts', at: 'player', h: p.h, i: 0, opened: 3, media: playerMedia(e, 0), showing })
    expect(panelArgs(p, e, undefined).showing).toBeNull()
    // on a page nothing plays: another video's subtitles are not this file's
    expect(panelArgs({ ...p, at: 'item' }, e, showing)).toMatchObject({ at: 'item', media: { title: 'Sintel' }, showing: null })
    expect(panelArgs(p, undefined, null).media).toBeNull()
  })
  it('says what is playing, as plain values', () => {
    const f = { p: 'Show/S01/Show.S01E02.mkv', l: 9, m: { type: 'episode', title: 'Show', show: 'Show', season: 1, episode: 2, epTitle: 'Two', year: 2010, dur: 60.4, ids: { imdb: 'tt1234567' } } }
    expect(playerMedia({ n: 'Show', files: [f] }, 0)).toEqual({ name: 'Show', file: 'Show.S01E02.mkv', size: 9, type: 'episode', title: 'Show', year: 2010, show: 'Show', season: 1, episode: 2, epTitle: 'Two', dur: 60, imdb: 'tt1234567' })
  })
  it('cleans hostile names and leaves out what it does not know', () => {
    const f = { p: 'a/x\u202e\n' + 'y'.repeat(400), l: -1, m: { type: 'other', title: { a: 1 }, season: '1', year: 1.5, dur: Infinity, ids: { imdb: 'tt1/../x' } } }
    const m = playerMedia({ files: [f] }, 0)
    expect(m.file).toMatch(/^x y+$/)
    expect(m.file.length).toBe(LINK_NAME_MAX)
    expect({ ...m, file: null }).toEqual({ name: null, file: null, size: null, type: null, title: null, year: null, show: null, season: null, episode: null, epTitle: null, dur: null, imdb: null })
    expect(playerMedia({ files: [{ p: 'x', l: 1 }] }, 0)).toMatchObject({ file: 'x', imdb: null })
    expect(playerMedia({ files: [] }, 0)).toBeNull()
    expect(playerMedia(undefined, 0)).toBeNull()
  })
})

describe('search rows from a network', () => {
  const row = v => v === 'ok'
  const T = { title: 'x', magnet: 'magnet:?xt=urn:btih:' + 'a'.repeat(40) }
  it('net, again and notice are for a plugin with networks; without them they are ignored as before', () => {
    const raw = { items: [{ title: 'a', net: 'ok' }, { title: 'b', net: 'no' }, { ...T, net: 'ok' }], again: 2000, notice: 'off' }
    const r = searchResults(raw, [], 30, undefined, row)
    expect(r.items.map(x => x.net)).toEqual(['ok', undefined, undefined]); expect(r).toMatchObject({ again: 2000, notice: 'off' })
    const plain = searchResults({ ...raw, notice: 'whatever' }, [])
    expect(plain.items.some(x => 'net' in x)).toBe(false); expect(Object.keys(plain)).toEqual(['items', 'more'])
  })
  it('takes a pause of 1 to 5 seconds and no words of the plugin\'s own', () => {
    const of = o => searchResults({ items: [], ...o }, [], 30, undefined, row)
    for (const again of [999, 5001, '2000', NaN, null, undefined]) expect(of({ again }).again).toBe(0)
    expect(of({ again: 1000 }).again).toBe(1000); expect(of({ notice: 'ready' }).notice).toBe(null)
    for (const notice of ['please pay', 5, {}]) expect(() => of({ notice })).toThrow('its notice is not the state of a network')
  })
  it('a round replaces the rows, and the rounds end', () => {
    const rec = { pages: [], more: false }
    providerRound(rec, { items: [1], more: false, again: 2000 }, 0); expect(rec).toMatchObject({ again: 2000, round: 0 }); expect(rec.pages.flat()).toHaveLength(1)
    providerRound(rec, { items: [2, 3, 4], more: false }, 0); expect(rec.pages.flat()).toEqual([2, 3, 4]) // the first round again: words now agreed to
    providerRound(rec, { items: [1, 2], more: false, again: 2000 }, 1); expect(rec.pages.flat()).toHaveLength(2)
    providerRound(rec, { items: [3], more: false, again: 2000 }, AGAIN.rounds); expect(rec.again).toBe(0)
    providerRound(rec, { items: [], more: false, notice: 'off' }, 1); expect(rec).toMatchObject({ again: 0, notice: 'off' }); expect(rec.pages.flat()).toEqual([])
  })
})
