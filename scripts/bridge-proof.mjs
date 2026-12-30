// Does a built bridge still work? Runs the released program itself, which the unit tests never do. No dependencies.
//
//   node scripts/bridge-proof.mjs <program> [--url <https page>] [--expect <text in it>]
//
// In an empty directory of its own, with its own port: starts it, asks for its state, has it fetch one https page (TLS,
// the built-in roots, gzip), gives it a torrent file whose data is half made (one piece of it wrong) and reads which
// pieces it takes, then tells it to quit and reads its log. Nothing of the torrent goes out: it is private, has no
// tracker, and DHT, local discovery and the public tracker list are off.
// The crash line is not tried: no released build has a switch that makes it panic (log.rs has the tests of that line).
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PIECE = 16384
export const BAD_PIECE = 2
export const SETTINGS = { v: 1, dht: false, localDiscovery: false, upload: false, trackerList: false, health: false, discover: false }
const PAGE = 'https://mote.watch/'
const IN_PAGE = '<title>Mote'

export function bencode (v) {
  if (typeof v === 'number') return Buffer.from(`i${v}e`)
  if (typeof v === 'string') v = Buffer.from(v)
  if (Buffer.isBuffer(v)) return Buffer.concat([Buffer.from(`${v.length}:`), v])
  const keys = Object.keys(v).sort()
  return Buffer.concat([Buffer.from('d'), ...keys.flatMap(k => [bencode(k), bencode(v[k])]), Buffer.from('e')])
}

const sha1 = b => createHash('sha1').update(b).digest()

// data -> { file, hash, onDisk, good, ranges }: the .torrent, its info-hash, the data with one byte of one piece
// changed, and how many bytes and which of the pieces are still right
export function torrent (data) {
  const pieces = []
  for (let at = 0; at < data.length; at += PIECE) pieces.push(sha1(data.subarray(at, at + PIECE)))
  const info = { length: data.length, name: 'proof.bin', 'piece length': PIECE, pieces: Buffer.concat(pieces), private: 1 }
  const onDisk = Buffer.from(data)
  onDisk[BAD_PIECE * PIECE] ^= 1
  const ranges = [[0, BAD_PIECE * PIECE], [(BAD_PIECE + 1) * PIECE, data.length]]
  return { file: bencode({ info }), hash: sha1(bencode(info)).toString('hex'), onDisk, good: data.length - PIECE, ranges }
}

// GET /state -> what it says of our one file, or null while the torrent is not there
export function fileOf (state, hash) {
  const t = state?.torrents?.find(t => t.infoHash === hash)
  return t?.files?.length ? { state: t.state, have: t.files[0].have } : null
}

// The answer to POST /fetch -> what is wrong with it, or null
export function fetchProblem (status, upstream, body, expect) {
  if (status !== 200) return `the bridge answered ${status}: ${body.slice(0, 200)}`
  if (upstream !== '200') return `the site answered ${upstream}`
  if (!body.includes(expect)) return `the page does not say "${expect}": not unpacked, or not the page`
  return null
}

export function logProblems (log) {
  const bad = log.split('\n').filter(l => / (PANIC|ERROR) /.test(l))
  if (!log.includes('Quit from the page.')) bad.push('the log does not say "Quit from the page."')
  return bad
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const freePort = () => new Promise((resolve, reject) => {
  const s = createServer()
  s.once('error', reject)
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) })
})

// asks until `ask` gives something other than null or throws for the last time
async function until (what, ask, running, ms = 60000) {
  let last
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    if (!running()) throw new Error(`the program ended while waiting for ${what}`)
    try {
      const got = await ask()
      if (got !== null) return got
      last = 'nothing yet'
    } catch (e) { last = e.message }
  }
  throw new Error(`waited ${ms / 1000} s for ${what}: ${last}`)
}

async function prove (program, url, expect, dir, say) {
  const [data, cache, keep] = ['data', 'cache', 'keep'].map(n => join(dir, n))
  mkdirSync(data)
  const port = await freePort()
  const token = randomBytes(16).toString('hex')
  // a pairing already there also means: not a new installation, so it does not ask first how torrents may connect
  writeFileSync(join(data, 'pairing.json'), JSON.stringify({ v: 1, port, token }))
  writeFileSync(join(data, 'settings.json'), JSON.stringify(SETTINGS))
  const t = torrent(randomBytes(4 * PIECE + 5000))
  mkdirSync(join(cache, t.hash), { recursive: true })
  writeFileSync(join(cache, t.hash, 'proof.bin'), t.onDisk)

  const child = spawn(program, ['--no-install', '--no-open', '--data-dir', data, '--cache-dir', cache, '--keep-dir', keep],
    { cwd: dir, env: { ...process.env, MOTE_NO_INSTALL: '1' }, stdio: 'inherit' })
  let ended = null
  const exit = new Promise(resolve => {
    child.once('error', e => resolve(ended = e.message))
    child.once('exit', (code, signal) => resolve(ended = signal ?? code))
  })
  const running = () => ended === null
  const api = async (path, init) => {
    const r = await fetch(`http://127.0.0.1:${port}/${token}${path}`, { signal: AbortSignal.timeout(30000), ...init })
    return { status: r.status, headers: r.headers, body: Buffer.from(await r.arrayBuffer()) }
  }
  const state = async () => {
    const r = await api('/state')
    if (r.status !== 200) throw new Error(`/state answered ${r.status}`)
    return JSON.parse(r.body)
  }
  try {
    await until('its state on loopback', state, running)
    say('it started and answers on loopback')

    for (let attempt = 1; ; attempt++) {
      const r = await api('/fetch', { method: 'POST', body: JSON.stringify({ url }) })
      const problem = fetchProblem(r.status, r.headers.get('x-mote-status'), r.body.toString(), expect)
      if (!problem) break
      if (attempt === 2) throw new Error(`https fetch of ${url}: ${problem}`)
      say(`https fetch failed once (${problem}), trying again`)
      await sleep(5000)
    }
    say(`it fetched ${url} over TLS with its built-in roots, and unpacked it`)

    const added = await api('/t', { method: 'POST', body: t.file })
    if (added.status !== 200) throw new Error(`adding the torrent: ${added.status}: ${added.body}`)
    const { infoHash } = JSON.parse(added.body)
    if (infoHash !== t.hash) throw new Error(`the info-hash is ${infoHash}, not ${t.hash}: it hashes wrongly`)
    const warm = await api(`/t/${t.hash}/mode`, { method: 'PUT', body: '{"mode":"warm"}' })
    if (warm.status !== 200) throw new Error(`asking for the whole torrent: ${warm.status}: ${warm.body}`)
    let file = null
    await until('the check of the pieces', async () => {
      file = fileOf(await state(), t.hash)
      return file && file.have === t.good ? file : null
    }, running).catch(e => { throw new Error(`${e.message}; it has ${file?.have} bytes (${file?.state}), ${t.good} are right`) })
    // a moment later still the same: the wrong piece is not taken after all
    await sleep(2000)
    const later = fileOf(await state(), t.hash)
    if (later?.have !== t.good) throw new Error(`it now has ${later?.have} bytes, ${t.good} are right`)
    // which pieces, not only how many
    const have = await api(`/t/${t.hash}/0/have`)
    const ranges = have.status === 200 ? JSON.stringify(JSON.parse(have.body).ranges) : `an answer of ${have.status}`
    if (ranges !== JSON.stringify(t.ranges)) throw new Error(`it has ${ranges}, the right pieces are ${JSON.stringify(t.ranges)}`)
    say(`it checked the pieces against their SHA-1: ${t.good} bytes taken, the wrong piece refused`)

    const part = await api(`/t/${t.hash}/0?peek=1`, { headers: { range: `bytes=0-${PIECE - 1}` } })
    if (part.status !== 206 || !part.body.equals(t.onDisk.subarray(0, PIECE))) throw new Error(`reading the first piece back: ${part.status}`)
    say('it gave a checked piece back over its stream route')
    say('the crash line is not tried: no released build can be made to panic (the tests of log.rs have it)')

    const quit = await api('/quit', { method: 'POST' })
    if (quit.status !== 202) throw new Error(`quit answered ${quit.status}`)
    let late
    const code = await Promise.race([exit, new Promise(resolve => { late = setTimeout(resolve, 30000, 'still running after 30 s') })])
    clearTimeout(late) // or node waits it out
    if (code !== 0) throw new Error(`it did not end cleanly: ${code}`)
    const bad = logProblems(readFileSync(join(data, 'bridge.log'), 'utf8'))
    if (bad.length) throw new Error(`bridge.log: ${bad.join(' | ')}`)
    say('it quit cleanly, and its log has no panic and no error')
  } finally {
    if (running()) { child.kill('SIGKILL'); await exit }
  }
}

async function main (args) {
  const [program, ...rest] = args
  const opts = { '--url': PAGE, '--expect': IN_PAGE }
  for (let i = 0; i < rest.length; i += 2) {
    if (!(rest[i] in opts) || rest[i + 1] === undefined) return usage()
    opts[rest[i]] = rest[i + 1]
  }
  if (!program || program.startsWith('--')) return usage()
  const dir = mkdtempSync(join(tmpdir(), 'mote-proof-'))
  try {
    await prove(resolve(program), opts['--url'], opts['--expect'], dir, line => console.log('proof: ' + line))
    console.log(`${program} works`)
    return 0
  } catch (e) {
    console.log(`::error::${program}: ${e.message}`)
    return 1
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}

function usage () {
  console.error('usage: node scripts/bridge-proof.mjs <program> [--url <https page>] [--expect <text in it>]')
  return 2
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2))
