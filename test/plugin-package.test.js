import { describe, it, expect } from 'vitest'
import { randomBytes } from 'node:crypto'
import { checkPackage, faultLine, fromZip, fromFiles, assetUrl, workerSource, sha256hex, encodeText } from '../js/plugin-package.js'
import { writeZip, ZIP_LIMITS } from '../js/plugin-zip.js'

const te = new TextEncoder()
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2])
const WEBP = new Uint8Array([...te.encode('RIFF'), 0, 0, 0, 0, ...te.encode('WEBP')])
const manifest = (files, over = {}) => ({ mote: 1, id: 'org.example.p', name: 'P', version: '1.0.0', description: 'd', author: 'a', license: 'MIT', main: 'main.js', files, ...over })
const entries = (obj) => new Map(Object.entries(obj).map(([k, v]) => [k, v instanceof Uint8Array ? v : te.encode(typeof v === 'string' ? v : JSON.stringify(v))]))

describe('plugin-package: checks', () => {
  it('accepts plugin.json plus exactly the listed files', () => {
    const r = checkPackage(entries({ 'plugin.json': manifest(['main.js', 'a.json', 'i.png', 'j.jpg', 'w.webp', 'r.md', 'x.svg']), 'main.js': 'x', 'a.json': '{}', 'i.png': PNG, 'j.jpg': JPG, 'w.webp': WEBP, 'r.md': '# r', 'x.svg': '<svg/>' }))
    expect(r.errors).toEqual([])
    expect(r.manifest.id).toBe('org.example.p')
  })
  it('checks each picture, and refuses the package for one mistake in it', () => {
    const scene = { mote: 'visual', id: 'one', name: 'One', layers: [{ shape: 'disc', color: 'a', x: 0.5, y: 0.5, r: 0.1 }] }
    const pack = (a, b) => checkPackage(entries({ 'plugin.json': manifest(['a.json', 'b.json'], { main: undefined, api: 8, permissions: ['visuals'], contributes: { visuals: ['a.json', 'b.json'] } }), 'a.json': a, 'b.json': b }))
    expect(pack(scene, { ...scene, id: 'two' }).visuals.map(v => v.id)).toEqual(['one', 'two'])
    expect(pack(scene, scene).errors).toEqual(['b.json: another picture already has the id "one"'])
    expect(pack(scene, { ...scene, id: 'two', layers: [{ shape: 'star' }] }).errors.join()).toMatch('b.json: layer 1: "shape" must be one of')
    expect(pack(scene, JSON.stringify(scene) + ' '.repeat(17000)).errors).toEqual(['"b.json" is larger than 16 KiB'])
  })
  it('names the line where JSON is broken', () => {
    const files = { 'plugin.json': manifest(['main.js', 'a.json']), 'main.js': '1', 'a.json': '{\n  "a": 1,\n  "b": x\n}' }
    expect(checkPackage(entries(files)).errors).toEqual(['"a.json" is not valid JSON: look at line 3'])
    const at = { '': 1, '{': 1, '{\n"a": 1\n"b": 2}': 3, '[1,\n2,\n]': 3, '{"a": [1, {}, [], {"b": null}],\n"c": 01}': 2, '{"a": "x\ny"}': 1, "{\n'a': 1}": 2, '[]\n]': 2, '{"a": tru}': 1, '{\n"a" 1}': 2, '[1]\n\nx': 3 }
    for (const [text, line] of Object.entries(at)) { expect(() => JSON.parse(text)).toThrow(); expect(faultLine(text), text).toBe(line) }
    expect(faultLine('[\n'.repeat(200000))).toBe(200001) // however deep
  })
  it('names every problem', () => {
    expect(checkPackage(new Map()).errors).toEqual(['the package has no plugin.json at its root'])
    expect(checkPackage(entries({ 'plugin.json': 'x'.repeat(70000) })).errors[0]).toMatch('larger than 64 KiB')
    expect(checkPackage(entries({ 'plugin.json': '{' })).errors).toEqual(['plugin.json is not valid JSON'])
    expect(checkPackage(entries({ 'plugin.json': { mote: 1 } })).manifest).toBeNull()
    const r = checkPackage(entries({
      'plugin.json': manifest(['main.js', 'gone.js', 'a.json', 'b.png', 'c.webp', 'd.txt']),
      'main.js': 'x',
      'a.json': '{nope',
      'b.png': JPG,
      'c.webp': new Uint8Array([...te.encode('RIFF'), 0, 0, 0, 0, ...te.encode('AVI ')]),
      'd.txt': new Uint8Array([0xff, 0xfe]),
      'extra.js': 'y'
    }))
    expect(r.manifest).toBeNull()
    expect(r.errors).toEqual([
      '"extra.js" is in the package but not listed in "files"',
      '"gone.js" is listed in "files" but missing from the package',
      '"a.json" is not valid JSON: look at line 1',
      '"b.png" is not a real .png image',
      '"c.webp" is not a real .webp image',
      '"d.txt" is not valid UTF-8 text'
    ])
  })
})

describe('plugin-package: from a zip and from files', () => {
  it('reads a zip, hashes the exact bytes and keeps them', async () => {
    const files = entries({ 'plugin.json': manifest(['main.js']), 'main.js': 'module.exports = {}' })
    const zip = await writeZip(files)
    const r = await fromZip(zip)
    expect(r.ok).toBe(true)
    expect(r.pkg.zip).toBe(zip)
    expect(r.pkg.sha256).toBe(await sha256hex(zip))
    expect(r.pkg.bytes).toBe(zip.length)
    expect((await fromZip(new Uint8Array([1, 2, 3]))).errors).toEqual(['not a zip file'])
    const bad = await fromZip(await writeZip(entries({ 'plugin.json': manifest(['main.js']) })))
    expect(bad).toEqual({ ok: false, errors: ['"main.js" is listed in "files" but missing from the package'], pkg: null })
  })
  it('packs files into the same deterministic zip every time', async () => {
    const a = await fromFiles(entries({ 'plugin.json': manifest(['main.js']), 'main.js': 'x' }))
    const b = await fromFiles([...entries({ 'main.js': 'x', 'plugin.json': manifest(['main.js']) })])
    expect(a.ok && b.ok).toBe(true)
    expect(a.pkg.sha256).toBe(b.pkg.sha256)
    expect((await fromZip(a.pkg.zip)).pkg.sha256).toBe(a.pkg.sha256)
  })
  it('refuses names a stored zip could not be read back with (case twins, a file that is also a folder)', async () => {
    const twins = await fromFiles(entries({ 'plugin.json': manifest(['main.js', 'MAIN.js']), 'main.js': 'x', 'MAIN.js': 'y' }))
    expect(twins.ok).toBe(false)
    expect(twins.errors[0]).toMatch('appears twice')
    const folder = await fromFiles(entries({ 'plugin.json': manifest(['main.js', 'a.js', 'a.js/b.js']), 'main.js': 'x', 'a.js': 'y', 'a.js/b.js': 'z' }))
    expect(folder.ok).toBe(false)
    expect(folder.errors[0]).toMatch('both a file and a folder')
  })
  it('applies the zip limits to files too', async () => {
    const many = new Map([['plugin.json', te.encode('{}')]])
    for (let i = 0; i < ZIP_LIMITS.entries; i++) many.set(i + '.js', te.encode(''))
    expect((await fromFiles(many)).errors[0]).toMatch('more than 200 files')
    const huge = entries({ 'plugin.json': manifest(['main.js']), 'main.js': new Uint8Array(ZIP_LIMITS.unpacked) })
    expect((await fromFiles(huge)).errors[0]).toMatch('larger than 8 MiB unpacked')
    expect((await fromFiles(entries({ 'plugin.json': '{' }))).errors).toEqual(['plugin.json is not valid JSON'])
    // incompressible text over 2 MiB packed
    const s = randomBytes(2.5 * 1024 * 1024).toString('base64') // deflate gets back what base64 added, no more
    const big = await fromFiles(entries({ 'plugin.json': manifest(['main.js', 'big.txt']), 'main.js': 'x', 'big.txt': s }))
    expect(big.errors[0]).toMatch('larger than 2 MiB packed')
  })
})

describe('plugin-package: assets and the worker script', () => {
  it('turns package images into data: URLs and nothing else', async () => {
    const r = await fromFiles(entries({ 'plugin.json': manifest(['main.js', 'i.png', 'j.jpg', 'w.webp', 'x.svg']), 'main.js': 'x', 'i.png': PNG, 'j.jpg': JPG, 'w.webp': WEBP, 'x.svg': '<svg/>' }))
    expect(assetUrl(r.pkg, 'i.png')).toMatch(/^data:image\/png;base64,iVBORw0KGgo/)
    expect(assetUrl(r.pkg, 'j.jpg')).toMatch(/^data:image\/jpeg;base64,/)
    expect(assetUrl(r.pkg, 'w.webp')).toMatch(/^data:image\/webp;base64,/)
    expect(assetUrl(r.pkg, 'x.svg')).toBe('data:image/svg+xml;base64,' + btoa('<svg/>'))
    expect(assetUrl(r.pkg, 'main.js')).toBeNull()
    expect(assetUrl(r.pkg, 'none.png')).toBeNull()
    expect(assetUrl(null, 'x.png')).toBeNull()
  })
  it('wraps each module in a function and data files as text, never evaluating anything', async () => {
    const r = await fromFiles(entries({ 'plugin.json': manifest(['main.js', 'lib/x.mjs', 'd.json', 'r.md']), 'main.js': 'module.exports = 1', 'lib/x.mjs': 'exports.y = 2', 'd.json': '{"a":"</script>"}', 'r.md': 'readme' }))
    const src = workerSource(r.pkg)
    expect(src).toContain('"main.js": function (module, exports, require, mote) {\nmodule.exports = 1\n}')
    expect(src).toContain('"lib/x.mjs": function')
    expect(src).toContain('"d.json": { json: "{\\"a\\":\\"</script>\\"}" }')
    expect(src).not.toContain('readme')
    expect(src).toContain('"main":"main.js"')
    expect(encodeText('a')).toEqual(new Uint8Array([97]))
  })
  it('decodes only modules and data files: a package with real images still starts', async () => {
    const r = await fromFiles(entries({ 'plugin.json': manifest(['main.js', 'i.png', 'j.jpg', 'w.webp']), 'main.js': 'module.exports = 1', 'i.png': PNG, 'j.jpg': JPG, 'w.webp': WEBP }))
    expect(r.ok).toBe(true)
    const src = workerSource(r.pkg)
    expect(src).toContain('"main.js": function')
    expect(src).not.toContain('i.png')
  })
})
