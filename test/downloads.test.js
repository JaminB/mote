import { describe, it, expect } from 'vitest'
import { checkSnapshot, blocked, heldFor, whyWord, etaWords, actionKey, actionOf, panelModel, NOTE, MAX_GROUPS } from '../js/downloads.js'

const H = '08ada5a7a6183aae1e09d831df6748d566095a10'
const H2 = 'c9e1aa7a6183aae1e09d831df6748d566095a10f'
const file = (o = {}) => ({ index: 5, path: 'Sintel/Sintel.mp4', length: 129241752, have: 54000000, why: 'watching', mode: 'stream', status: 'fetching', down: 1200000, eta: 63, ...o })
const item = (o = {}) => ({ infoHash: H, name: 'Sintel', state: 'live', peers: 12, down: 1200000, up: 30000, have: 54000000, length: 129241752, eta: 63, more: 0, files: [file()], ...o })
const snap = (o = {}) => ({ at: 1766264000, streamFirst: false, starved: false, quiet: false, down: 1234567, up: 2345, held: 0, items: [item()], ...o })

describe('checkSnapshot', () => {
  it('accepts the documented shape', () => {
    const s = checkSnapshot(snap({ items: [item(), { infoHash: H2, name: '', state: 'resolving', why: 'metadata', since: 12, background: true, files: [] }] }))
    expect(s.items).toHaveLength(2)
    expect(s.items[0].files[0]).toMatchObject({ index: 5, why: 'watching', eta: 63 })
    expect(s.items[1]).toEqual({ infoHash: H2, name: '', state: 'resolving', since: 12, background: true, files: [] })
    expect(checkSnapshot(snap({ items: [item({ eta: null, files: [file({ eta: null, have: 2e9 })] })] })).items[0].files[0]).toMatchObject({ eta: null, have: 129241752 })
  })
  it('keeps any number of torrents, and caps only what is drawn', () => {
    const hash = i => i.toString(16).padStart(40, '0')
    const many = (n, status) => Array.from({ length: n }, (_, i) => item({ infoHash: hash(i), files: [file({ status: status(i) })] }))
    const last = MAX_GROUPS + 1
    // only the last torrent, past what is drawn, is fetching: stop all must still be offered
    const s = checkSnapshot(snap({ items: many(last + 1, i => i === last ? 'fetching' : 'paused') }))
    expect(s.items).toHaveLength(last + 1)
    const m = panelModel(s)
    expect(m.groups).toHaveLength(MAX_GROUPS)
    expect([m.stopAll, m.more]).toEqual([true, 'and 2 more torrents'])
    // only the last one is paused: its player must still know
    const p = checkSnapshot(snap({ items: many(last + 1, i => i === last ? 'paused' : 'fetching') }))
    expect([heldFor(p, hash(last), 5), heldFor(p, hash(0), 5)]).toEqual([true, false])
    expect(panelModel(checkSnapshot(snap({ items: many(201, () => 'paused') }))).more).toBe('')
    // one bad entry still refuses the list, wherever it is
    expect(checkSnapshot(snap({ items: [...many(last, () => 'paused'), 7] }))).toBe(null)
  })
  it.each([
    ['not an object', null],
    ['no items', { ...snap(), items: undefined }],
    ['bad at', snap({ at: -1 })],
    ['bad down', snap({ down: 'x' })],
    ['bad hash', snap({ items: [item({ infoHash: '../x' })] })],
    ['upper-case hash', snap({ items: [item({ infoHash: H.toUpperCase() })] })],
    ['long name', snap({ items: [item({ name: 'x'.repeat(1001) })] })],
    ['unknown state', snap({ items: [item({ state: 'seeding' })] })],
    ['too many files', snap({ items: [item({ files: Array(51).fill(file()) })] })],
    ['files not an array', snap({ items: [item({ files: {} })] })],
    ['bad peers', snap({ items: [item({ peers: NaN })] })],
    ['bad eta', snap({ items: [item({ eta: 'soon' })] })],
    ['bad file index', snap({ items: [item({ files: [file({ index: 1.5 })] })] })],
    ['bad why', snap({ items: [item({ files: [file({ why: 'seeding' })] })] })],
    ['bad status', snap({ items: [item({ files: [file({ status: 'done' })] })] })],
    ['bad file eta', snap({ items: [item({ files: [file({ eta: -3 })] })] })],
    ['file not an object', snap({ items: [item({ files: [null] })] })],
    ['resolving without since', snap({ items: [{ infoHash: H, name: '', state: 'resolving' }] })],
    ['item not an object', snap({ items: [7] })]
  ])('refuses %s', (_, raw) => expect(checkSnapshot(raw)).toBe(null))
})

describe('blocked and heldFor', () => {
  it('says why background work waits', () => {
    expect(blocked(null)).toBe(null)
    expect(blocked(checkSnapshot(snap()))).toBe(null)
    expect(blocked(checkSnapshot(snap({ streamFirst: true })))).toBe('stream')
    expect(blocked(checkSnapshot(snap({ streamFirst: true, quiet: true })))).toBe('stopped')
  })
  it('finds a file the user paused', () => {
    const s = checkSnapshot(snap({ items: [item({ files: [file({ status: 'paused' }), file({ index: 6 })] })] }))
    expect(heldFor(s, H, 5)).toBe(true)
    expect(heldFor(s, H, 6)).toBe(false)
    expect(heldFor(s, H2, 5)).toBe(false)
    expect(heldFor(null, H, 5)).toBe(false)
  })
})

describe('words', () => {
  it('why', () => {
    expect(['watching', 'warm', 'keep', 'peek', 'metadata', 'x'].map(whyWord)).toEqual(['watching', 'warm', 'keep', 'reading tags', 'getting file details', ''])
  })
  it.each([[null, ''], [-1, ''], [0.2, '1 s left'], [42, '42 s left'], [63, '1 min left'], [3540, '59 min left'], [3600, '1 h left'], [7500, '2 h 5 min left']])('eta %s -> %s', (s, w) => expect(etaWords(s)).toBe(w))
  it('action keys round-trip and refuse anything else', () => {
    expect(actionOf(actionKey('pause', H, 3))).toEqual({ op: 'pause', hash: H, idx: 3 })
    expect(actionOf(actionKey('resume', H))).toEqual({ op: 'resume', hash: H, idx: null })
    expect(actionOf(`pause|${H}`)).toEqual({ op: 'pause', hash: H, idx: null })
    for (const k of ['delete|' + H + '|', 'pause|x|1', `pause|${H}|-1`, `pause|${H}|1|2`, `pause|${H}|1e3`, '']) expect(actionOf(k)).toBe(null)
  })
})

describe('panelModel', () => {
  it('while the bridge lets no torrent out: the reason, never the peers, and no button that seems to lift it', () => {
    const it0 = { infoHash: 'a'.repeat(40), name: 'One', state: 'live', peers: 0, down: 0, up: 0, have: 5, length: 10, eta: null, more: 0, files: [{ index: 0, path: 'One.mp4', length: 10, have: 5, why: 'watching', mode: 'stream', status: 'fetching', down: 0, eta: null }] }
    const s = checkSnapshot({ at: 1, quiet: true, down: 0, up: 0, held: 1, items: [it0, { infoHash: 'b'.repeat(40), name: '', state: 'resolving', since: 9 }] })
    const m = panelModel(s, { closed: { word: 'stopped', text: 'Stopped: x is off.', own: false } })
    expect(m).toMatchObject({ note: 'Stopped: x is off.', stopAll: false, resumeAll: false }); expect(JSON.stringify(m)).not.toMatch(/peers/)
    expect(m.groups.map(g => g.line)).toEqual(['stopped', 'getting file details · stopped']); expect(m.groups[0].files[0]).toMatchObject({ text: '50% · 5 of 10 B · stopped', label: 'pause' })
    expect(panelModel(s, { closed: { word: 'stopped', text: 'You stopped it.', own: true } }).note).toBe('') // the line with "go on" says it
    expect(panelModel(s)).toMatchObject({ note: NOTE.stopped, stopAll: true, resumeAll: true }) // a bridge without a gate: as before
  })
  it('nothing fetching', () => {
    expect(panelModel(null)).toBe(null)
    expect(panelModel(checkSnapshot(snap({ items: [] })))).toEqual({ empty: true, more: '', note: '', stopAll: false, resumeAll: false, groups: [] })
  })
  it('a watched film: torrent line, file line, pause', () => {
    const m = panelModel(checkSnapshot(snap({ streamFirst: true })))
    expect(m).toMatchObject({ empty: false, note: NOTE.stream, stopAll: true, resumeAll: false })
    const g = m.groups[0]
    expect(g).toMatchObject({ key: 't:' + H, name: 'Sintel', line: '1.1 MB/s down · 29.3 KB/s up · 12 peers', action: actionKey('pause', H), label: 'pause', more: '' })
    expect(g.files[0]).toMatchObject({ key: `f:${H}:5`, idx: 5, name: 'Sintel.mp4', why: 'watching', text: '41% · 54 of 129 MB · 1.1 MB/s · 1 min left', action: actionKey('pause', H, 5), label: 'pause' })
    expect(g.files[0].fraction).toBeCloseTo(0.418, 2)
  })
  it('the peers as everywhere on the page: your other Mote is not a stranger, and is named while it gives', () => {
    const one = motes => panelModel(checkSnapshot(snap({ streamFirst: true })), { motes }).groups[0].line
    const fm = { attached: true, pieces: 8, bytes: 8 * 65536 }
    expect(one(() => ({ fromMotes: fm, giving: true, name: 'Desk' }))).toBe('1.1 MB/s down · 29.3 KB/s up · from Desk and 11 peers')
    expect(one(() => ({ fromMotes: fm, giving: true, name: '' }))).toBe('1.1 MB/s down · 29.3 KB/s up · from your other Mote and 11 peers')
    expect(one(() => ({ fromMotes: fm, giving: false, name: 'Desk' })), 'gave, gives nothing now').toBe('1.1 MB/s down · 29.3 KB/s up · 11 peers')
    expect(one(() => ({ fromMotes: { attached: true, pieces: 0 }, giving: false, name: 'Desk' })), 'nothing given yet').toBe('1.1 MB/s down · 29.3 KB/s up · 12 peers')
    expect(one(() => null), 'an older bridge').toBe('1.1 MB/s down · 29.3 KB/s up · 12 peers')
    expect(one(undefined)).toBe('1.1 MB/s down · 29.3 KB/s up · 12 peers')
    const asked = []
    one(h => { asked.push(h); return null })
    expect(asked).toEqual([H])
    const solo = panelModel(checkSnapshot(snap({ items: [item({ peers: 1 })] })), { motes: () => ({ fromMotes: fm, giving: true, name: 'Desk' }) }).groups[0].line
    expect(solo).toBe('1.1 MB/s down · 29.3 KB/s up · from Desk')
  })
  it('each status in words, and the torrent action when all or some are held', () => {
    const files = [
      file({ index: 0, why: 'keep', status: 'paused' }),
      file({ index: 1, why: 'warm', status: 'waiting' }),
      file({ index: 2, why: 'keep', down: 0, eta: null }),
      file({ index: 3, why: 'peek', length: 2e9, have: 1e9, down: 0 }),
      file({ index: 4, why: 'warm', length: 900, have: 0, down: 5000, eta: null })
    ]
    const g = panelModel(checkSnapshot(snap({ held: 1, items: [item({ files, more: 12, peers: 1, state: 'paused' })] }))).groups[0]
    expect(g.files.map(f => f.text)).toEqual(['paused', 'waiting for the stream', '41% · 54 of 129 MB · waiting for peers', '50% · 1 of 2 GB', '0% · 0 of 900 B · 4.9 KB/s'])
    expect(g.files.map(f => f.label)).toEqual(['resume', 'pause', 'pause', '', 'pause'])
    expect(g.files[3].action).toBe(null)
    expect(g.label).toBe('pause')
    expect(g.more).toBe('and 12 more files')
    expect(g.line).toBe('1.1 MB/s down · 29.3 KB/s up · 1 peer · paused')
    const all = panelModel(checkSnapshot(snap({ held: 2, items: [item({ more: 1, files: [file({ status: 'paused' }), file({ index: 6, why: 'peek' })] })] })))
    expect(all).toMatchObject({ stopAll: false, resumeAll: true })
    expect(all.groups[0]).toMatchObject({ label: 'resume', action: actionKey('resume', H), more: 'and 1 more file' })
    const peekOnly = panelModel(checkSnapshot(snap({ items: [item({ files: [file({ why: 'peek' })] })] }))).groups[0]
    expect([peekOnly.action, peekOnly.label]).toEqual([null, ''])
    expect(panelModel(checkSnapshot(snap({ items: [item({ length: 0, files: [file({ length: 0, have: 0 })] })] }))).groups[0].files[0].fraction).toBe(1)
  })
  it('resolving magnets have no actions; a nameless one is named from the library', () => {
    const s = checkSnapshot(snap({ quiet: true, items: [{ infoHash: H2, name: '', state: 'resolving', since: 12, background: true, files: [] }, { infoHash: H, name: '', state: 'resolving', since: 3, files: [] }] }))
    const m = panelModel(s, { title: h => h === H2 ? 'Big Buck Bunny' : null })
    expect(m).toMatchObject({ note: NOTE.stopped, stopAll: true, resumeAll: true })
    expect(m.groups[0]).toMatchObject({ name: 'Big Buck Bunny', line: 'getting file details · 12 s', action: null, files: [] })
    expect(m.groups[1].name).toBe(H.slice(0, 12))
    expect(panelModel(s).groups[0].name).toBe(H2.slice(0, 12))
  })
})

describe('files from a network', () => {
  const net = (o = {}) => item({ net: 'example', files: [file({ path: 'A/01 Song.flac', why: 'warm', down: 0, eta: null, ...o })] })
  const text = (o, extra) => panelModel(checkSnapshot(snap({ items: [net(o)] })), extra).groups[0].files[0].text
  it('are taken with their own states, which a torrent has not', () => {
    expect(checkSnapshot(snap({ items: [net({ status: 'queued', place: 7 })] })).items[0]).toMatchObject({ net: 'example', files: [{ place: 7 }] })
    expect(checkSnapshot(snap({ items: [item({ files: [file({ status: 'queued' })] })] }))).toBeNull()
    expect(checkSnapshot(snap({ items: [net({ status: 'failed', why: 'offline', place: -1 })] })).items[0].files[0].place).toBeNull()
  })
  it.each([
    [{ status: 'queued', place: 0 }, 'next in line'], [{ status: 'queued', place: 1 }, 'in line, 1st'], [{ status: 'queued', place: 12 }, 'in line, 12th'], [{ status: 'queued' }, 'in line'],
    [{ status: 'asking' }, 'asking…'], [{ status: 'paused' }, 'paused'], [{ status: 'waiting' }, /^waiting · 41%/], [{ status: 'stopped' }, /^stopped · 41%/],
    [{ status: 'fetching' }, /^arriving · 41% · [^·]+$/], [{ status: 'fetching', down: 1200000, eta: 63 }, /^arriving · .*\/s · /],
    [{ status: 'failed', why: 'offline' }, 'Whoever has it is not there now. Mote tries again later.'], [{ status: 'failed', why: 'gone' }, 'It is not there any more.'],
    [{ status: 'failed', why: 'something new' }, 'It could not be fetched. Mote tries again later.'], [{ status: 'failed', why: 'toString' }, 'It could not be fetched. Mote tries again later.']
  ])('%o', (o, want) => expect(text(o)).toEqual(want instanceof RegExp ? expect.stringMatching(want) : want))
  it('name the network only when told to, and say that all is stopped', () => {
    const m = panelModel(checkSnapshot(snap({ items: [net()] })), { netName: () => 'Example' })
    expect(m.groups[0].line).toBe('from networks · Example')
    expect(panelModel(checkSnapshot(snap({ items: [net()] }))).groups[0].line).toBe('from networks')
    expect(text({ status: 'fetching' }, { closed: { word: 'proxy gone' } })).toContain('proxy gone')
  })
})
