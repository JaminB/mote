// scripts/bridge-proof.mjs: what it makes and reads, and that the release workflow runs it on every file it can.
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { BAD_PIECE, PIECE, SETTINGS, bencode, fetchProblem, fileOf, logProblems, torrent } from '../scripts/bridge-proof.mjs'

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replaceAll('\r\n', '\n')

describe('torrent', () => {
  const data = Buffer.alloc(3 * PIECE + 7, 1)
  const t = torrent(data)

  it('writes bencode with the keys in order', () => {
    expect(bencode({ b: 'xy', a: 3 }).toString()).toBe('d1:ai3e1:b2:xye')
    expect(t.file.toString('latin1')).toMatch(/^d4:infod6:lengthi49159e4:name9:proof\.bin12:piece lengthi16384e6:pieces80:/)
    expect(t.file.toString('latin1')).toContain('7:privatei1ee')
  })
  it('names the info dictionary by its SHA-1, and hashes each piece of the right data', () => {
    const info = t.file.subarray('d4:info'.length, -1)
    expect(t.hash).toBe(createHash('sha1').update(info).digest('hex'))
    expect(t.file.includes(createHash('sha1').update(data.subarray(3 * PIECE)).digest())).toBe(true)
  })
  it('changes one byte of one piece on the disk, and counts the rest as right', () => {
    const changed = [...t.onDisk].flatMap((b, i) => b === data[i] ? [] : [i])
    expect(changed).toEqual([BAD_PIECE * PIECE])
    expect(t.good).toBe(data.length - PIECE)
    expect(t.ranges).toEqual([[0, 2 * PIECE], [3 * PIECE, data.length]])
    expect(data[BAD_PIECE * PIECE]).toBe(1)
  })
})

describe('what the bridge answers', () => {
  it('finds its file in the state', () => {
    const state = { torrents: [{ infoHash: 'a', state: 'live', files: [{ have: 5 }] }] }
    expect(fileOf(state, 'a')).toEqual({ state: 'live', have: 5 })
    expect(fileOf(state, 'b')).toBe(null)
    expect(fileOf({}, 'a')).toBe(null)
  })
  it('takes a fetched page only with both statuses right and its text readable', () => {
    expect(fetchProblem(200, '200', '<title>Mote', '<title>Mote')).toBe(null)
    expect(fetchProblem(502, null, '{"error":"certificate"}', 'x')).toContain('502: {"error":"certificate"}')
    expect(fetchProblem(200, '404', 'x', 'x')).toContain('404')
    expect(fetchProblem(200, '200', '\u001f\u008b', '<title>Mote')).toContain('not unpacked')
  })
  it('fails a log with a panic, an error or no quit', () => {
    expect(logProblems('t INFO Quit from the page.\n')).toEqual([])
    expect(logProblems('t PANIC at src/a.rs:1:2\nt ERROR no\nt INFO Quit from the page.')).toEqual(['t PANIC at src/a.rs:1:2', 't ERROR no'])
    expect(logProblems('t INFO Restarting…')).toHaveLength(1)
  })
  it('is given settings the bridge takes: every name is one of settings.rs', () => {
    const rs = read('bridge/src/settings.rs')
    for (const k of Object.keys(SETTINGS)) if (k !== 'v') expect(rs).toContain(`"${k}"`)
  })
  it('looks for the title the site has', () => {
    expect(read('index.html')).toContain('<title>Mote')
  })
})

describe('bridge-release.yml', () => {
  const yml = read('.github/workflows/bridge-release.yml')

  it('runs the proof on every file a runner can run, before the file is handed on', () => {
    const at = [...yml.matchAll(/node \.\.\/scripts\/bridge-proof\.mjs (\S+)/g)]
    expect(at.map(m => m[1])).toEqual(['"$GITHUB_WORKSPACE/${{', './mote-bridge', './mote-bridge-x64', './mote-bridge'])
    for (const m of at) expect(m.index).toBeLessThan(yml.indexOf('actions/upload-artifact'))
  })
  it('tests a release build on tags and runs by hand only, which takes too long for every pull request', () => {
    const job = yml.slice(yml.indexOf('\n  tests-release:'))
    expect(/^ {4}if: (.*)$/m.exec(job)[1]).toBe("startsWith(github.ref, 'refs/tags/') || github.event_name == 'workflow_dispatch'")
  })
  it('runs it when the script changes', () => {
    expect(yml).toContain("'scripts/bridge-proof.mjs'")
  })
})
