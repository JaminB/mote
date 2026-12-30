import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { look, publish } from '../scripts/app-publish.mjs'
import { note } from '../scripts/app-release.mjs'

// With `on`, files are kept here instead of on the disk, for the script too: a virus scanner can hold each new file for seconds
// (measured in the test that breaks off at every step: 16 of 17 s in writing SHA256SUMS). The first test keeps to the real disk.
const memory = vi.hoisted(() => ({ on: false, files: new Map(), dirs: 0 }))
vi.mock('node:fs', async original => {
  const fs = await original()
  const or = (name, fake) => (...a) => memory.on ? fake(...a) : fs[name](...a)
  return {
    ...fs,
    mkdtempSync: or('mkdtempSync', prefix => prefix + ++memory.dirs),
    mkdirSync: or('mkdirSync', () => {}),
    existsSync: or('existsSync', f => memory.files.has(f)),
    writeFileSync: or('writeFileSync', (f, data) => { memory.files.set(f, Buffer.from(data)) }),
    readFileSync: or('readFileSync', (f, enc) => {
      const b = memory.files.get(f)
      if (!b) throw new Error('no such file: ' + f)
      return enc ? b.toString(enc) : Buffer.from(b)
    }),
    rmSync: or('rmSync', dir => { for (const f of [...memory.files.keys()]) if (f.startsWith(dir)) memory.files.delete(f) })
  }
})

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const KEYS = [publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex')]
const PEM = privateKey.export({ format: 'pem', type: 'pkcs8' })
const REPO = 'somebody/mote'

// GitHub's releases as far as these scripts know them. breakAt: the step of the nth change that fails, done half where GitHub would.
class Hub {
  releases = []
  ids = 0
  steps = 0
  breakAt = 0
  clock = 0
  latest = null // GitHub's mark, once somebody set it
  step () { if (++this.steps === this.breakAt) throw new Error('the connection broke') }
  put (r, file) {
    r.assets = r.assets.filter(a => a.name !== basename(file)) // --clobber: gone first
    this.step()
    const bytes = readFileSync(file)
    r.assets.push({ name: basename(file), state: 'uploaded', digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'), bytes })
  }

  gh = (...a) => {
    const after = f => a[a.indexOf(f) + 1]
    const of = tag => this.releases.find(r => r.tag_name === tag)
    if (a[0] === 'api' && a[1]?.endsWith('/releases/latest')) {
      if (!this.latest) throw new Error('HTTP 404')
      return JSON.stringify({ tag_name: this.latest })
    }
    if (a[0] === 'api' && a[1] === '--paginate') return JSON.stringify([this.releases])
    if (a[0] === 'api' && a[2] === 'DELETE') { this.step(); this.releases = this.releases.filter(r => !a[3].endsWith('/' + r.id)); return '' }
    const tag = a[2]
    if (a[1] === 'download') {
      const f = of(tag).assets.find(x => x.name === after('-p'))
      writeFileSync(a.includes('-O') ? after('-O') : join(after('-D'), f.name), f.bytes)
    } else if (a[1] === 'create') {
      expect(a).toContain('--latest=false')
      expect(a.includes('--prerelease')).toBe(tag === 'app-latest')
      if (of(tag)) throw new Error('there is one already')
      this.step()
      const r = { id: ++this.ids, tag_name: tag, draft: true, prerelease: a.includes('--prerelease'), assets: [] } // gh itself makes a draft, uploads, then publishes
      this.releases.push(r)
      for (const f of a.slice(a.indexOf('--notes') + 2)) this.put(r, f)
      this.step()
      if (!a.includes('--draft')) this.out(r)
    } else if (a[1] === 'edit' && a.includes('--latest')) {
      this.step()
      this.latest = tag
    } else if (a[1] === 'edit') {
      expect(a).toContain('--draft=false')
      this.step()
      this.out(of(tag))
    } else if (a[1] === 'upload') this.put(of(tag), a[3])
    else throw new Error('unknown: ' + a.join(' '))
    return ''
  }

  out (r) { r.draft = false; r.published_at = new Date(Date.UTC(2026, 11, 3) + ++this.clock * 1000).toISOString() }

  seen () { return Object.fromEntries(this.releases.filter(r => !r.draft).map(r => [r.tag_name, Object.fromEntries(r.assets.map(x => [x.name, x.bytes.toString()]))])) }
}

// The whole job: another build gives other bytes each time, as a repeated one may
let build = 0
function job (hub, version) {
  const dir = mkdtempSync(join(tmpdir(), 'mote-app-'))
  try {
    const apk = join(dir, `mote-${version}.apk`)
    if (!look(hub.gh, REPO, version, dir, KEYS)) { expect(existsSync(apk)).toBe(false); writeFileSync(apk, `build ${++build} of ${version}`) }
    writeFileSync(join(dir, 'mote-app.manifest'), note(readFileSync(apk), version, '2026-12-03', PEM))
    publish(hub.gh, REPO, version, dir, KEYS)
  } finally { rmSync(dir, { recursive: true }) }
}
function whole (hub, version) {
  const s = hub.seen()
  const apk = s[version][`mote-${version}.apk`]
  expect(s['app-latest']['mote-app.manifest']).toBe(note(Buffer.from(apk), version, '2026-12-03', PEM))
  expect(s[version].SHA256SUMS).toMatch(new RegExp(`^[0-9a-f]{64}  mote-${version}\\.apk\\n$`))
  expect(hub.releases.filter(r => r.draft)).toEqual([])
}

describe('scripts/app-publish.mjs', () => {
  beforeEach(() => { memory.on = true })
  afterEach(() => { memory.on = false; memory.files.clear() })
  it('publishes the first version, and the next', () => {
    memory.on = false
    const hub = new Hub()
    job(hub, '0.1.0')
    whole(hub, '0.1.0')
    job(hub, '0.2.0')
    whole(hub, '0.2.0')
    expect(Object.keys(hub.seen()).sort()).toEqual(['0.1.0', '0.2.0', 'app-latest'])
  }, 30000)
  it('broken off at any step it is finished by another run, and a file that was out is never exchanged', () => {
    for (const first of [true, false]) {
      let broke = 0
      for (let at = 1; ; at++) {
        const hub = new Hub()
        if (!first) job(hub, '0.1.0')
        hub.steps = 0
        hub.breakAt = at
        let failed = false
        try { job(hub, '0.2.0') } catch (e) { expect(e.message).toBe('the connection broke'); failed = true }
        if (!failed) break
        broke++
        const out = hub.seen()['0.2.0']
        if (out) expect(Object.keys(out).sort()).toEqual(['SHA256SUMS', 'mote-0.2.0.apk']) // never half of one
        hub.breakAt = 0
        job(hub, '0.2.0')
        whole(hub, '0.2.0')
        if (out) expect(hub.seen()['0.2.0']).toEqual(out)
      }
      expect(broke).toBeGreaterThan(5)
    }
  }, 30000)
  it('once more after all went well changes nothing', () => {
    const hub = new Hub()
    job(hub, '0.1.0')
    const s = hub.seen()
    job(hub, '0.1.0')
    expect(hub.seen()).toEqual(s)
  })
  it('refuses an older version, with a note and without one', () => {
    const hub = new Hub()
    job(hub, '0.2.0')
    expect(() => job(hub, '0.1.9')).toThrow('0.2.0 is out, and newer than 0.1.9')
    const release = hub.releases.find(r => r.tag_name === '0.2.0')
    hub.releases = hub.releases.filter(r => r !== release)
    expect(() => job(hub, '0.1.9')).toThrow('0.2.0 is out, and newer than 0.1.9')
    hub.releases = [release]
    expect(() => job(hub, '0.1.9')).toThrow('newer')
  })
  it('refuses a note of somebody else, a release without its file, and a note about another file', () => {
    const hub = new Hub()
    job(hub, '0.1.0')
    const dir = mkdtempSync(join(tmpdir(), 'mote-app-'))
    expect(() => look(hub.gh, REPO, '0.2.0', dir, [])).toThrow('not signed')
    hub.releases.find(r => r.tag_name === '0.1.0').assets = []
    expect(() => job(hub, '0.1.0')).toThrow('without mote-0.1.0.apk')
    writeFileSync(join(dir, 'mote-0.3.0.apk'), 'one')
    writeFileSync(join(dir, 'mote-app.manifest'), note(Buffer.from('two'), '0.3.0', '2026-12-03', PEM))
    expect(() => publish(hub.gh, REPO, '0.3.0', dir, KEYS)).toThrow('not about this file')
    rmSync(dir, { recursive: true })
  })
  it('stops when this version came out with another file in between, or with one GitHub says nothing about', () => {
    const hub = new Hub()
    job(hub, '0.1.0')
    const s = hub.seen()
    const dir = mkdtempSync(join(tmpdir(), 'mote-app-'))
    const [apk, about] = [join(dir, 'mote-0.1.0.apk'), join(dir, 'mote-app.manifest')]
    writeFileSync(apk, 'another build')
    writeFileSync(about, note(readFileSync(apk), '0.1.0', '2026-12-03', PEM))
    expect(() => publish(hub.gh, REPO, '0.1.0', dir, KEYS)).toThrow('another file')
    writeFileSync(apk, s['0.1.0']['mote-0.1.0.apk'])
    writeFileSync(about, note(readFileSync(apk), '0.1.0', '2026-12-03', PEM))
    publish(hub.gh, REPO, '0.1.0', dir, KEYS)
    for (const a of hub.releases.find(r => r.tag_name === '0.1.0').assets) delete a.digest
    expect(() => publish(hub.gh, REPO, '0.1.0', dir, KEYS)).toThrow('another file')
    expect(hub.seen()).toEqual(s)
    rmSync(dir, { recursive: true })
  })
  it('keeps "latest" with the bridge, and says when Obtainium would take something else: it warns, and undoes nothing', () => {
    const hub = new Hub()
    hub.releases.push({ id: 900, tag_name: 'bridge-v0.1.0', draft: false, prerelease: false, published_at: '2026-12-01T00:00:00Z', assets: [] })
    hub.latest = 'bridge-v0.1.0'
    const warned = []
    const spy = vi.spyOn(console, 'log').mockImplementation(said => warned.push(said))
    job(hub, '0.1.0')
    expect(warned).toEqual([])
    hub.latest = '0.1.0' // as GitHub could by itself
    job(hub, '0.1.0')
    expect(hub.latest).toBe('bridge-v0.1.0')
    expect(warned).toEqual(['::warning::"latest" was 0.1.0: it is bridge-v0.1.0 again'])
    hub.releases.push({ id: 901, tag_name: 'other', draft: false, prerelease: false, published_at: '2027-01-01T00:00:00Z', assets: [{ name: 'other.apk' }] })
    job(hub, '0.1.0')
    expect(warned[1]).toBe('::warning::Obtainium would show other with other.apk, not 0.1.0 with mote-0.1.0.apk')
    expect(hub.releases.map(r => r.tag_name)).toContain('0.1.0')
    spy.mockRestore()
  })
  it('the desktop bridge and other releases are nothing to it', () => {
    const hub = new Hub()
    hub.releases.push({ id: 900, tag_name: 'bridge-v9.9.9', draft: false, assets: [] }, { id: 901, tag_name: 'bridge-v9.9.10', draft: true, assets: [] })
    job(hub, '0.1.0')
    expect(hub.releases.filter(r => r.id >= 900)).toHaveLength(2)
  })
})
