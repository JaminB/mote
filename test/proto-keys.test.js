// Security review #8: a key that comes from a definition, a manifest or a site is looked up on plain
// objects, and names such as "constructor" reach Object.prototype. Every such lookup, fuzzed with those
// names: each must be refused (or simply not found), never accepted and never a crash.
import { describe, it, expect } from 'vitest'
import { validateDefinition } from '../js/source-def.js'
import { parseDocument, selectAll, decodeEntities } from '../js/source-dom.js'
import { normalize, normalizeFields, suppliedOf } from '../js/source-fields.js'
import { checkPackage } from '../js/plugin-package.js'
import { createSource } from '../js/source-run.js'

const NAMES = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']
const hosts = ['a.example.org']
const te = new TextEncoder()
const def = () => ({ 'mote-source': 1, id: 'x', name: 'x', description: 'x', kinds: ['movie'], requests: { s: { url: 'https://a.example.org/s', query: { q: '{query}' }, response: 'json' } }, search: { request: 's', rows: 'items', fields: { title: 'title' } }, lists: { l: { request: 's', label: 'L', rows: 'items', fields: { title: 'title' } } } })
const setKey = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true })

describe('lookups by a name from outside never reach Object.prototype', () => {
  for (const k of NAMES) {
    it(`definition names: ${k}`, () => {
      const cases = [
        d => { d.search.request = k },
        d => { setKey(d.search.fields, k, 'x') },
        d => { setKey(d.requests, k, { url: 'https://a.example.org/x', response: 'json' }) },
        d => { d.search.vars = {}; setKey(d.search.vars, k, { var: 'query' }) },
        d => { d.search.kinds = {}; setKey(d.search.kinds, k, 'a') },
        d => { d.search.fields.title = { var: k } },
        d => { d.search.fields.title = { field: k } },
        d => { d.search.fields.title = { path: 'title', pipe: [{ [k]: 1 }] } },
        d => { d.search.fields.title = { path: 'title', pipe: [k] } },
        d => { d.search.paging = { type: k } },
        d => { d.requests.s.response = k },
        d => { d.requests.s.method = k },
        d => { d.kinds = [k] },
        d => { d.search.keep = [{ field: k, present: true }] },
        d => { d.search.keep = [{ value: 'title', [k]: 1 }] }
      ]
      for (const [n, mut] of cases.entries()) {
        const d = def(); mut(d)
        let r
        expect(() => { r = validateDefinition(JSON.parse(JSON.stringify(d)), { hosts }) }, `case ${n}`).not.toThrow()
        // pipe [k] and kinds { k } may be harmless names elsewhere; what matters is no crash and no prototype value taken
        if (r.def) expect(JSON.stringify(r.def), `case ${n}`).not.toMatch(/function|\[native code\]/)
      }
    })
    it(`documents, selectors and fields: ${k}`, () => {
      expect(() => parseDocument(`<${k}><p>x</p><li>y</${k}>`, 'html')).not.toThrow()
      const doc = parseDocument('<a b="1">t</a>', 'html')
      expect(selectAll(doc, `[${k}]`)).toEqual([])
      expect(selectAll(doc, `[${k}^=x]`)).toEqual([])
      expect(selectAll(doc, `[${k}=x i]`)).toEqual([])
      expect(decodeEntities(`&${k};`)).toBe(`&${k};`)
      for (const f of ['language', 'source', 'vcodec', 'hdr', 'acodec', 'kind', 'country', 'resolution']) expect(normalize(f, k), f).toBeUndefined()
      expect(normalize(k, 'x')).toBeUndefined()
      expect(Object.keys(normalizeFields(JSON.parse(`{"title":"t","${k}":"x"}`)).fields)).toEqual(['title'])
      expect(suppliedOf(JSON.parse(`{"${k}":{"md":{"title":"t"}}}`), { by: 'org.a.b' })).toBe(null)
    })
    it(`manifest shelves and the interpreter's ids: ${k}`, async () => {
      const man = { mote: 1, id: 'org.x.y', name: 'Zed', version: '1.0.0', description: 'd', author: 'a', license: 'MIT', files: ['s.json'], permissions: ['net', 'ui'], hosts, contributes: { sources: ['s.json'], tabs: [{ id: 't', label: 'Things', shelves: [{ source: 'x', list: k }] }] } }
      const files = m => new Map([['plugin.json', te.encode(JSON.stringify(m))], ['s.json', te.encode(JSON.stringify(def()))]])
      const r1 = checkPackage(files(man))
      expect(r1.manifest ?? null).toBe(null)
      man.contributes.tabs[0].shelves[0] = { source: k, list: 'l' }
      let r2
      expect(() => { r2 = checkPackage(files(man)) }).not.toThrow()
      expect(r2.manifest ?? null).toBe(null)
      const { def: d } = validateDefinition(def(), { hosts })
      const src = createSource(d, { hosts, fetch: async () => ({ status: 200, url: 'https://a.example.org/s', type: 'application/json', body: '{"items":[]}' }) })
      await expect(src.list(k)).rejects.toThrow('has no list')
      await expect(src.search({ query: 'q', kind: k })).resolves.toMatchObject({ items: [] })
    })
  }
})
