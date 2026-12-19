import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { readPluginDir, runPlugin, fakeDeps } from '../../../test/pluginkit.js'

const require = createRequire(import.meta.url)
const ia = require('../lib/ia.js')
const dir = join(dirname(fileURLToPath(import.meta.url)), '..')
const HASH = 'f093943e16798ef9bb00d115da1f9d28ecae6246'
const doc = (over = {}) => ({ identifier: 'sintel-2010', title: 'Sintel', creator: ['Blender Foundation'], year: '2010', item_size: 1269907375, btih: HASH.toUpperCase(), mediatype: 'movies', description: '<p>A <b>dragon</b> &amp; a girl.</p>', ...over })

describe('archive-search: the Internet Archive API', () => {
  it('builds a search that keeps the user\'s words inside their group', () => {
    const u = new URL(ia.searchUrl('sintel) OR (mediatype:texts', 2))
    expect(u.host).toBe('archive.org')
    expect(u.searchParams.get('q')).toBe('(sintel AND mediatype AND texts) AND mediatype:(movies OR audio) AND btih:*')
    expect(u.searchParams.getAll('fl[]')).toContain('btih')
    expect(u.searchParams.get('page')).toBe('2')
  })
  it('makes a magnet with the Archive\'s own two trackers (what its torrents announce to) and no web seed', () => {
    expect(ia.magnet(doc())).toBe('magnet:?xt=urn:btih:' + HASH + '&dn=Sintel' +
      '&tr=' + encodeURIComponent('http://bt1.archive.org:6969/announce') + '&tr=' + encodeURIComponent('http://bt2.archive.org:6969/announce'))
  })
  it('ranks by downloads, so the item people mean comes before podcasts that mention it', () => {
    const u = new URL(ia.searchUrl('sintel', 1))
    expect(u.searchParams.getAll('sort[]')).toEqual(['downloads desc'])
    expect(u.searchParams.get('q')).toMatch('btih:*')
  })
  it('keeps only items with an identifier and a torrent, and knows when there is more', () => {
    const r = ia.page({ response: { numFound: 45, docs: [doc(), doc({ btih: undefined }), doc({ identifier: '../x' }), null] } }, 1)
    expect(r.docs).toHaveLength(1)
    expect(r.more).toBe(true)
    expect(ia.page({ response: { numFound: 45, docs: [] } }, 3).more).toBe(false)
    expect(() => ia.page({ error: 'x' }, 1)).toThrow('does not understand')
  })
  it('turns a document into a result row', () => {
    const x = ia.item(doc(), 'A dragon & a girl.')
    expect(x).toMatchObject({ title: 'Sintel', subtitle: 'Blender Foundation · A dragon & a girl.', meta: ['video'], year: 2010, size: 1269907375, link: 'https://archive.org/details/sintel-2010', image: 'https://archive.org/services/img/sintel-2010' })
    const bare = ia.item(doc({ title: undefined, creator: undefined, year: 'n.d.', item_size: undefined, mediatype: 'audio' }), '')
    expect(bare).toMatchObject({ title: 'sintel-2010', subtitle: null, year: null, size: null, meta: ['audio'] })
  })
})

describe('archive-search: the plugin, run in the host', () => {
  const answer = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const parse = (html) => ({ body: { textContent: html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&') } })
  it('searches, parsing descriptions with the host\'s parser', async () => {
    const deps = fakeDeps({ parse })
    deps.net = { bridge: () => null, fetch: answer(200, { response: { numFound: 1, docs: [doc()] } }) }
    const p = await runPlugin(readPluginDir(dir), { deps })
    const r = await p.call('search', { provider: 'items', query: 'sintel', page: 1 })
    expect(r.more).toBe(false)
    expect(r.items[0].subtitle).toBe('Blender Foundation · A dragon & a girl.')
    expect(r.items[0].magnet).toMatch(HASH)
    p.close()
  })
  it('reports an error answer and copes with no results', async () => {
    const deps = fakeDeps({ parse })
    deps.net = { bridge: () => null, fetch: answer(503, {}) }
    const p = await runPlugin(readPluginDir(dir), { deps })
    await expect(p.call('search', { provider: 'items', query: 'x', page: 1 })).rejects.toThrow('answered 503')
    p.close()
    const d2 = fakeDeps({ parse })
    d2.net = { bridge: () => null, fetch: answer(200, { response: { numFound: 0, docs: [] } }) }
    const q = await runPlugin(readPluginDir(dir), { deps: d2 })
    expect(await q.call('search', { provider: 'items', query: 'nothing', page: 1 })).toEqual({ items: [], more: false })
    q.close()
  })
})
