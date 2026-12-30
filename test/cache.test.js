import { describe, it, expect } from 'vitest'
import {
  trackersToRestore, RESTORE_MAX, restoreSupported, restoreCheckDue, RESTORE_ASK,
  pct, completeHere, fileState, fileWords, keptPlace, fileActions, controlsFor, CONTROLS_TEXT, torrentSummary, torrentActions, MARK_LABEL, STATE_LABEL,
  mergeState, cacheUsage, haveSpans, servingLine, forgetPlan, overview, adoptEntry, bridgeError, storageNote, rowKey
} from '../js/cache.js'

const MB = 1024 * 1024
const file = (extra = {}) => ({ path: 'Sintel/Sintel.mp4', length: 100 * MB, mode: 'stream', have: 0, complete: false, localPath: null, ...extra })
const torrent = (files, extra = {}) => ({ infoHash: 'a'.repeat(40), name: 'Sintel', magnet: 'magnet:?xt=urn:btih:' + 'a'.repeat(40), lastUsed: 10, state: 'paused', files, ...extra })
const ids = list => list.map(a => a.id)

describe('pct', () => {
  it('never says 100% for something unfinished, nor 0% for something begun', () => {
    expect(pct(0)).toBe('0%')
    expect(pct(0.001)).toBe('<1%')
    expect(pct(0.345)).toBe('34%')
    expect(pct(0.9999)).toBe('99%')
    expect(pct(1)).toBe('100%')
    expect(pct(2)).toBe('100%')
    expect(pct(NaN)).toBe('0%')
    expect(pct(-1)).toBe('0%')
  })
})

describe('completeHere', () => {
  const t = { files: [{ length: 5, have: 5, complete: true }, { length: 5, have: 2, complete: false }] }
  it('is said of one file, or of all of them', () => {
    expect([completeHere(t, 0), completeHere(t, 1), completeHere(t, 2), completeHere(t)]).toEqual([true, false, false, false])
    expect(completeHere({ files: [t.files[0]] })).toBe(true)
    for (const no of [null, {}, { files: [] }]) expect(completeHere(no)).toBe(false)
  })
})

describe('fileState', () => {
  it('reads every state from mode and bytes', () => {
    expect(fileState(file()).state).toBe('none')
    expect(fileState(file({ have: MB })).state).toBe('partial')
    expect(fileState(file({ mode: 'warm', have: MB })).state).toBe('warming')
    expect(fileState(file({ mode: 'keep' })).state).toBe('keeping')
    expect(fileState(file({ have: 100 * MB, complete: true })).state).toBe('cached')
    expect(fileState(file({ mode: 'warm', have: 100 * MB, complete: true })).state).toBe('cached')
    expect(fileState(file({ mode: 'keep', have: 100 * MB, complete: true, localPath: 'C:\\k\\Sintel.mp4' }))).toMatchObject({ state: 'kept', localPath: 'C:\\k\\Sintel.mp4', ready: true })
  })

  it('takes the larger of /state and the live count, capped at the length', () => {
    expect(fileState(file({ have: MB }), 3 * MB)).toMatchObject({ have: 3 * MB, fraction: 0.03 })
    expect(fileState(file({ have: 5 * MB }), MB).have).toBe(5 * MB)
    expect(fileState(file(), 200 * MB)).toMatchObject({ state: 'cached', have: 100 * MB, fraction: 1, ready: true })
  })

  it('copes with nonsense and an empty file', () => {
    expect(fileState()).toMatchObject({ state: 'none', mode: 'stream', have: 0, length: 0, fraction: 0, ready: false })
    expect(fileState({ mode: 'bogus', length: 0, complete: true })).toMatchObject({ state: 'cached', fraction: 1, mode: 'stream' })
    expect(fileState({ length: 10, have: -4 }, 'x').have).toBe(0)
  })
})

describe('fileWords', () => {
  it('words each state', () => {
    expect(fileWords(fileState(file()))).toEqual({ label: 'not cached', detail: '' })
    expect(fileWords(fileState(file({ have: 25 * MB })))).toEqual({ label: 'partly cached', detail: '25% · 25.0 MB of 100 MB' })
    expect(fileWords(fileState(file({ have: 100 * MB, complete: true })))).toEqual({ label: 'cached', detail: 'on disk · plays without peers' })
    expect(fileWords(fileState(file({ mode: 'keep', complete: true, localPath: 'x' }))).detail).toBe('on disk · plays without peers')
    expect(fileWords(fileState(file({ mode: 'keep', complete: true }))).detail).toBe('moving into the keep folder')
  })

  it('a kept file copied to a keep folder on another drive says so (0.8.1 copying), and only a kept one', () => {
    const copying = fileState(file({ mode: 'keep', complete: true, copying: true }))
    expect(copying).toMatchObject({ state: 'kept', copying: true, localPath: null })
    expect(fileWords(copying)).toEqual({ label: 'kept', detail: 'copying to the keep folder · plays from the cache' })
    expect(keptPlace(copying)).toBe('copying to the keep folder · plays from the cache')
    expect(keptPlace(fileState(file({ mode: 'keep', complete: true })))).toBe('moving into the keep folder')
    expect(keptPlace(null)).toBe('moving into the keep folder')
    expect(fileState(file({ mode: 'keep', have: MB, copying: true })).copying).toBe(false) // still keeping: no copy yet
    expect(fileState(file({ mode: 'keep', complete: true, copying: 'yes' })).copying).toBe(false)
    expect(fileWords(fileState(file({ mode: 'keep', complete: true, copying: true, localPath: 'x' }))).detail).toBe('on disk · plays without peers')
    // copying changes only the detail line, which is redrawn on every update: the buttons (and their focus) stay
    expect(rowKey(copying)).toBe(rowKey(fileState(file({ mode: 'keep', complete: true }))))
  })

  it('says how fetching goes, from the live torrent', () => {
    const w = fileState(file({ mode: 'warm', have: 50 * MB }))
    expect(fileWords(w).detail).toBe('50% · 50.0 MB of 100 MB · starting')
    expect(fileWords(w, { peers: 0, down: 0, state: 'live' }).detail).toMatch(/waiting for peers$/)
    expect(fileWords(w, { peers: 3, down: 2 * MB, state: 'live' }).detail).toMatch(/2\.0 MB\/s from 3 peers$/)
    expect(fileWords(w, { state: 'checking' }).detail).toMatch(/checking data on disk$/)
    expect(fileWords(w, { state: 'error' }).detail).toMatch(/stopped by an error$/)
    expect(fileWords(fileState(file({ mode: 'keep' })), { peers: 1, down: 0 }).label).toBe('keeping')
  })

  it('has a label for every state', () => {
    for (const s of ['none', 'partial', 'warming', 'keeping', 'cached', 'kept']) expect(STATE_LABEL[s]).toBeTruthy()
  })
})

describe('fileActions', () => {
  it('offers warm and keep before anything is fetched', () => {
    expect(ids(fileActions(fileState(file())))).toEqual(['warm', 'keep'])
    expect(fileActions(fileState(file({ have: 1 }))).map(a => a.mode)).toEqual(['warm', 'keep'])
  })
  it('offers keep or back to streaming while warming', () => {
    expect(fileActions(fileState(file({ mode: 'warm' })))).toMatchObject([{ id: 'keep', mode: 'keep' }, { id: 'stopWarm', mode: 'stream', label: 'stop warming' }])
  })
  it('offers stopping while keeping', () => {
    expect(fileActions(fileState(file({ mode: 'keep' })))).toMatchObject([{ id: 'stopKeep', mode: 'stream' }])
  })
  it('offers keep for a cached file', () => {
    expect(ids(fileActions(fileState(file({ complete: true }))))).toEqual(['keep'])
  })
  it('offers moving back and deleting, as separate actions, for a kept file', () => {
    const a = fileActions(fileState(file({ mode: 'keep', complete: true, localPath: 'x' })))
    expect(a).toMatchObject([{ id: 'unkeep', mode: 'stream' }, { id: 'deleteKept', mode: null, label: 'delete file' }])
    expect(a.every(x => x.tip)).toBe(true)
  })
  it('offers nothing for an unknown state', () => expect(fileActions({ state: 'odd' })).toEqual([]))
})

describe('controlsFor', () => {
  it('needs the bridge', () => {
    expect(controlsFor()).toBe('bridge')
    expect(controlsFor({ bridge: false, cache: { persistent: true, limit: 1 } })).toBe('bridge')
  })
  it('waits for /state before drawing anything', () => expect(controlsFor({ bridge: true })).toBe('unknown'))
  it('knows a --no-cache bridge', () => {
    expect(controlsFor({ bridge: true, cache: { persistent: false, limit: null } })).toBe('off')
    expect(controlsFor({ bridge: true, cache: { persistent: true, limit: null } })).toBe('off')
  })
  it('shows controls on a caching bridge', () => expect(controlsFor({ bridge: true, cache: { persistent: true, limit: 20e9 } })).toBe('controls'))
  it('has words for the cases without controls', () => {
    expect(CONTROLS_TEXT.bridge).toMatch(/need the bridge/)
    expect(CONTROLS_TEXT.off).toMatch(/--no-cache/)
  })
})

describe('torrentSummary', () => {
  it('adds up cached and kept bytes, and marks the tile', () => {
    const s = torrentSummary(torrent([
      file({ have: 10 * MB }),
      file({ length: MB, mode: 'keep', complete: true, have: MB, localPath: 'x' }),
      file({ mode: 'warm', have: 5 * MB })
    ]))
    expect(s).toMatchObject({ total: 201 * MB, cached: 15 * MB, kept: MB, keptFiles: 1, warming: 1, mark: 'kept' })
    expect(s.text).toBe('15.0 MB cached · 1 file kept (1.0 MB) · fetching 1 file')
  })
  it('uses live counts per file', () => {
    expect(torrentSummary(torrent([file()]), { files: [100 * MB] })).toMatchObject({ mark: 'cached', cached: 100 * MB })
  })
  it('marks partial and empty torrents', () => {
    expect(torrentSummary(torrent([file({ have: 1 })])).mark).toBe('partial')
    expect(torrentSummary(torrent([file()]))).toMatchObject({ mark: null, text: 'nothing on disk' })
    expect(torrentSummary(null)).toMatchObject({ files: [], mark: null })
    expect(MARK_LABEL.partial).toBe('part cached')
  })
})

describe('torrentActions', () => {
  const acts = files => ids(torrentActions(torrentSummary(torrent(files))))
  it('offers warm all and keep all for an untouched torrent, and nothing to drop', () => {
    expect(acts([file(), file()])).toEqual(['warmAll', 'keepAll'])
  })
  it('warm all names the other files when one is kept, so the kept file is not moved back to the cache', () => {
    const one = torrentActions(torrentSummary(torrent([file({ mode: 'keep', complete: true }), file(), file({ mode: 'keep' }), file()])))
    expect(one.find(a => a.id === 'warmAll')).toMatchObject({ mode: 'warm', only: [1, 3] })
    const none = torrentActions(torrentSummary(torrent([file(), file()])))
    expect(none.find(a => a.id === 'warmAll').only).toBeUndefined()
  })
  it('offers stop and drop while fetching, when nothing is kept', () => {
    expect(acts([file({ mode: 'warm', have: 1 }), file({ mode: 'warm' })])).toEqual(['keepAll', 'stopAll', 'drop'])
  })
  it('does not offer stop when a kept file would be moved back by it', () => {
    expect(acts([file({ mode: 'warm', have: 1 }), file({ mode: 'keep', complete: true, localPath: 'x' })])).toEqual(['keepAll', 'drop'])
  })
  it('offers nothing for a torrent that is all kept or being kept; keep and drop for a cached one', () => {
    expect(acts([file({ mode: 'keep', complete: true, localPath: 'x' }), file({ mode: 'keep' })])).toEqual([])
    expect(acts([file({ complete: true })])).toEqual(['keepAll', 'drop'])
  })
})

describe('cacheUsage', () => {
  it('compares the cache with its limit', () => {
    expect(cacheUsage({ used: 5e9, limit: 20e9, persistent: true })).toMatchObject({ on: true, fraction: 0.25, text: '4.7 GB of 18.6 GB cache used' })
  })
  it('says so when the cache is off', () => {
    expect(cacheUsage({ used: 10, limit: null, persistent: false })).toMatchObject({ on: false, limit: null, fraction: null, text: '10 B in a temporary folder, deleted on exit' })
  })
  it('copes with nothing and a zero limit', () => {
    expect(cacheUsage(null)).toEqual({ on: false, used: 0, limit: null, fraction: null, text: '' })
    expect(cacheUsage({ used: 1, limit: 0, persistent: true }).fraction).toBeNull()
  })
})

describe('haveSpans', () => {
  it('turns byte ranges into merged fractions', () => {
    expect(haveSpans([[50, 75], [0, 25], [20, 30]], 100)).toEqual({ spans: [[0, 0.3], [0.5, 0.25]], fraction: 0.55 })
  })
  it('widens a single piece so it stays visible, without running past the end', () => {
    expect(haveSpans([[0, 1]], 10000).spans).toEqual([[0, 0.002]])
    expect(haveSpans([[9999, 10000]], 10000).spans[0][1]).toBeCloseTo(0.0001)
  })
  it('clamps and drops nonsense', () => {
    expect(haveSpans([[-5, 10], [50, 200], [5, 5], 'x', [1]], 100)).toEqual({ spans: [[0, 0.1], [0.5, 0.5]], fraction: 0.6 })
    expect(haveSpans(null, 100)).toEqual({ spans: [], fraction: 0 })
    expect(haveSpans([[0, 1]], 0)).toEqual({ spans: [], fraction: 0 })
  })
})

describe('servingLine', () => {
  const live = { peers: 3, down: 2 * MB }
  it('says the cache when the latest bytes came from disk, and the split so far', () => {
    expect(servingLine({ source: 'disk', fromDisk: 75, fromPeers: 25 }, live)).toEqual({ source: 'disk', text: 'from the cache · read 75% from cache, 25% from peers', share: 0.75 })
  })
  it('splits reads into parts that add up to 100', () => {
    expect(servingLine({ source: 'disk', fromDisk: 465, fromPeers: 535 }).text).toBe('from the cache · read 47% from cache, 53% from peers')
    expect(servingLine({ source: 'disk', fromDisk: 999, fromPeers: 1 }).text).toBe('from the cache · read 99% from cache, 1% from peers')
    expect(servingLine({ source: 'peers', fromDisk: 1, fromPeers: 999 }).text).toMatch(/read 1% from cache, 99% from peers$/)
    expect(servingLine({ source: 'disk', fromDisk: 5, fromPeers: 0 }).text).toBe('from the cache · read 100% from cache, 0% from peers')
  })
  it('names peers and speed when the bytes come from peers', () => {
    expect(servingLine({ source: 'peers', fromDisk: 0, fromPeers: 10 }, live).text).toBe('from 3 peers at 2.0 MB/s · read 0% from cache, 100% from peers')
    expect(servingLine({ source: 'peers' }, null).text).toBe('from 0 peers at 0 B/s')
  })
  it('says waiting, with or without peers', () => {
    expect(servingLine({ waiting: true }, { peers: 0 })).toMatchObject({ source: 'waiting', text: 'waiting for peers' })
    expect(servingLine({ waiting: true }, live).text).toBe('waiting for data · 3 peers')
  })
  it('speaks of the kept file, without a split', () => {
    const fs = fileState(file({ mode: 'keep', complete: true, localPath: 'x' }))
    expect(servingLine({ source: 'disk', fromDisk: 10, fromPeers: 0 }, live, fs).text).toBe('from the kept file')
    expect(servingLine(null, live, fs).text).toBe('from the kept file')
  })
  it('a ready file not read lately is still from the cache; otherwise nothing', () => {
    expect(servingLine(null, null, fileState(file({ complete: true }))).text).toBe('from the cache')
    expect(servingLine(null, null, fileState(file()))).toEqual({ source: null, text: '', share: null })
  })
})

describe('forgetPlan', () => {
  it('asks first when anything is on disk, and lists kept files', () => {
    const p = forgetPlan(torrent([file({ have: 5 }), file({ mode: 'keep', complete: true, length: 10, have: 10, localPath: 'K\\a' })]))
    expect(p).toEqual({ confirm: true, cached: 5, kept: [{ idx: 1, path: 'Sintel/Sintel.mp4', localPath: 'K\\a', length: 10 }] })
  })
  it('does not ask when nothing is on disk or the bridge does not know it', () => {
    expect(forgetPlan(torrent([file()]))).toEqual({ confirm: false, kept: [], cached: 0 })
    expect(forgetPlan(null)).toEqual({ confirm: false, kept: [], cached: 0 })
    expect(forgetPlan({ files: undefined })).toEqual({ confirm: false, kept: [], cached: 0 })
  })
})

describe('overview', () => {
  const state = {
    cache: { dir: 'C', used: 30, limit: 100, persistent: true },
    keepDir: 'K',
    torrents: [
      torrent([file({ have: 10 })], { infoHash: '1'.repeat(40), lastUsed: 5 }),
      torrent([file({ mode: 'keep', complete: true, length: 20, localPath: 'K\\x' })], { infoHash: '2'.repeat(40), lastUsed: 9, name: '' }),
      torrent([file()], { infoHash: '3'.repeat(40) }),
      torrent([file()], { infoHash: '4'.repeat(40) })
    ]
  }
  it('lists what is on disk, most recent first, and what the library lacks', () => {
    const o = overview(state, h => h !== '2'.repeat(40) && h !== '3'.repeat(40))
    expect(o.rows.map(r => r.hash[0])).toEqual(['2', '1'])
    expect(o.rows[0]).toMatchObject({ name: '222222222222', inLibrary: false })
    expect(o.rows[1].inLibrary).toBe(true)
    expect(o.known.map(r => r.hash[0])).toEqual(['3'])
    expect(o.totals).toEqual({ cached: 10, kept: 20 })
    expect(o.keepDir).toBe('K')
    expect(o.usage.fraction).toBe(0.3)
  })
  it('copes with no state', () => {
    expect(overview(null)).toMatchObject({ rows: [], known: [], keepDir: null, totals: { cached: 0, kept: 0 } })
    expect(overview({ torrents: [{ infoHash: '5'.repeat(40), files: [] }] }).known[0]).toMatchObject({ name: '555555555555', magnet: '', lastUsed: 0 })
  })
})

describe('adoptEntry', () => {
  it('builds library fields from what the bridge knows', () => {
    expect(adoptEntry(torrent([file({ length: 3 }), file({ path: 'Sintel/a.srt', length: 4 })]), ['udp://t'])).toEqual({
      n: 'Sintel', size: 7, files: [{ p: 'Sintel/Sintel.mp4', l: 3 }, { p: 'Sintel/a.srt', l: 4 }], tr: ['udp://t']
    })
    expect(adoptEntry({})).toEqual({ n: '', size: 0, files: [], tr: [] })
  })
})

describe('mergeState', () => {
  const t = (infoHash, mode) => ({ infoHash, mode })
  const now = { cache: { used: 1 }, torrents: [t('a', 'keep'), t('b', 'stream')] }
  it('takes a whole answer when nothing changed meanwhile, or there was none before', () => {
    const answer = { torrents: [t('a', 'stream')] }
    expect(mergeState(answer, now, new Set())).toBe(answer)
    expect(mergeState(answer, null, new Set(['a']))).toBe(answer)
  })
  it('keeps what the page changed since, and still learns of a torrent the bridge has just got to know', () => {
    const m = mergeState({ cache: { used: 2 }, torrents: [t('a', 'stream'), t('b', 'warm'), t('c', 'stream')] }, now, new Set(['a']))
    expect(m.cache.used).toBe(2)
    expect(m.torrents).toEqual([t('b', 'warm'), t('c', 'stream'), t('a', 'keep')])
  })
  it('does not bring back what the bridge said it no longer knows', () => {
    expect(mergeState({ torrents: [t('x', 'stream'), t('a', 'stream')] }, now, new Set(['x'])).torrents).toEqual([t('a', 'stream')])
  })
})

describe('bridgeError', () => {
  it('turns refusals into what to do', () => {
    expect(bridgeError(409, '{"error":"none"}')).toBe('none'); expect(bridgeError(409, '{"error":"the torrent is being read"}')).toMatch(/being played/) // never the braces
    expect(bridgeError(409, 'the torrent is being read')).toMatch(/being played/)
    expect(bridgeError(409, 'larger than the cache limit')).toMatch(/Keep it instead/)
    expect(bridgeError(409, 'the cache is off (--no-cache)')).toBe(CONTROLS_TEXT.off)
    expect(bridgeError(409, 'the torrent has kept files: add kept=delete or kept=leave')).toMatch(/kept files/)
    expect(bridgeError(404, 'unknown torrent')).toMatch(/does not know/)
    expect(bridgeError(500, 'disk full')).toBe('disk full')
    expect(bridgeError(500)).toBe('The bridge refused (500).')
  })
  it('says when the file details never came, only for an ask that needed them', () => {
    const words = 'The bridge could not get this torrent\'s file details. Try again when it has peers.'
    expect(bridgeError(404, 'unknown torrent', { resolving: true })).toBe(words)
    expect(bridgeError(504, 'no metadata from peers within 60 s', { resolving: true })).toBe(words)
    expect(bridgeError(409, 'stopped', { resolving: true })).toMatch(/Resume there/)
    expect(bridgeError(409, 'larger than the cache limit', { resolving: true })).toMatch(/Keep it instead/)
    const closed = { word: 'stopped', text: 'You stopped it.' } // the bridge lets no torrent out: that is why, and not a want of peers
    for (const [status, t] of [[404, 'unknown torrent'], [504, 'no metadata'], [409, 'stopped']]) expect(bridgeError(status, t, { resolving: true, closed })).toBe(closed.text)
    expect(bridgeError(409, 'larger than the cache limit', { resolving: true, closed })).toMatch(/Keep it instead/); expect(bridgeError(404, '', { closed })).toMatch(/does not know/)
    expect(bridgeError(504, 'late')).toBe('late')
  })
})

describe('storageNote', () => {
  it('tells the truth for each mode', () => {
    expect(storageNote()).toMatch(/this tab only/)
    expect(storageNote({ bridge: true, cache: { persistent: false, limit: null } })).toMatch(/--no-cache/)
    expect(storageNote({ bridge: true, cache: { persistent: true, limit: 1 } })).toMatch(/stays in the bridge cache/)
    expect(storageNote({ bridge: true })).toMatch(/stays in the bridge cache/)
  })
})

describe('held files (paused under bridge)', () => {
  it('state, words and the resume action', () => {
    const w = fileState({ length: 100, have: 40, mode: 'warm', held: true })
    expect(w.held).toBe(true)
    expect(fileWords(w).detail).toBe('40% · 40 B of 100 B · paused')
    expect(fileActions(w).map(a => a.id)).toEqual(['resume', 'keep', 'stopWarm'])
    expect(fileActions(w)[0]).toMatchObject({ mode: null, label: 'resume' })
    const s = fileState({ length: 100, have: 40, held: true })
    expect(fileWords(s).detail).toBe('40% · 40 B of 100 B · paused')
    expect(fileState({ length: 100, have: 100, held: true }).held).toBe(false)
    expect(fileState({ length: 100, held: 'yes' }).held).toBe(false)
    expect(fileActions(fileState({ length: 100, have: 40 })).map(a => a.id)).toEqual(['warm', 'keep'])
  })
})

describe('rowKey', () => {
  it('changes when a pause changes the buttons, not when only numbers move', () => {
    const f = (o = {}) => fileState({ path: 'a', length: 100, mode: 'warm', have: 10, ...o })
    expect(rowKey(f({ held: true }))).not.toBe(rowKey(f()))
    expect(rowKey(f({ held: true, have: 50 }))).toBe(rowKey(f({ held: true })))
    expect(rowKey(f({ have: 50 }))).toBe(rowKey(f()))
    expect(rowKey(f({ mode: 'keep' }))).not.toBe(rowKey(f()))
  })
})

describe('trackersToRestore', () => {
  const H1 = 'a'.repeat(40)
  const H2 = 'b'.repeat(40)
  const H3 = 'c'.repeat(40)
  const A = 'udp://a.example.org:1337/announce'
  const B = 'udp://b.example.org:6969'
  const mag = (h, tr = []) => 'magnet:?xt=urn:btih:' + h + tr.map(t => '&tr=' + encodeURIComponent(t)).join('')
  it('sends the trackers the library holds and the bridge lost, once per torrent', () => {
    const items = [{ h: H1, n: 'One', tr: [A, B] }, { h: H2, tr: [A] }, { h: H3, tr: [B] }]
    const torrents = [{ infoHash: H1, magnet: mag(H1) }, { infoHash: H2, magnet: mag(H2, [A + '/']) }]
    const done = new Set()
    const out = trackersToRestore(items, torrents, done)
    // H2 already has A (a trailing slash is the same tracker); H3 the bridge does not know
    expect(out).toEqual([{ hash: H1, magnet: mag(H1, [A, B]) }])
    done.add(H1)
    expect(trackersToRestore(items, torrents, done)).toEqual([])
  })
  it('sends only the missing ones, never for items without trackers or bad rows', () => {
    const torrents = [{ infoHash: H1, magnet: mag(H1, [A]) }, { infoHash: H2, magnet: 'junk' }, null, { infoHash: H3 }]
    const items = [{ h: H1, tr: [A, B] }, { h: H2, tr: [] }, { h: H3, tr: [A] }, null, { tr: [A] }]
    expect(trackersToRestore(items, torrents, new Set())).toEqual([{ hash: H1, magnet: mag(H1, [B]) }])
    expect(trackersToRestore(undefined, undefined, new Set())).toEqual([])
  })
  it('a torrent the bridge holds with an unreadable magnet gets all of them', () => {
    expect(trackersToRestore([{ h: H2, tr: [A] }], [{ infoHash: H2, magnet: 'junk' }], new Set())).toEqual([{ hash: H2, magnet: mag(H2, [A]) }])
  })
  it('compares with the original the bridge stored, not the shareable magnet', () => {
    const P = 'https://t.example.org/SECRET/announce'
    const torrents = [{ infoHash: H1, magnet: mag(H1), original: mag(H1, [P]) }]
    expect(trackersToRestore([{ h: H1, tr: [P] }], torrents, new Set())).toEqual([])
    expect(trackersToRestore([{ h: H1, tr: [P, A] }], torrents, new Set())).toEqual([{ hash: H1, magnet: mag(H1, [A]) }])
  })
  it('stops at RESTORE_MAX a call', () => {
    const hs = Array.from({ length: RESTORE_MAX + 3 }, (_, i) => i.toString(16).padStart(40, '0'))
    const out = trackersToRestore(hs.map(h => ({ h, tr: [A] })), hs.map(h => ({ infoHash: h, magnet: mag(h) })), new Set())
    expect(out).toHaveLength(RESTORE_MAX)
  })
})

describe('restoreCheckDue', () => {
  it('asks again a minute after a refusal, and checks a yes again every ten minutes', () => {
    expect(restoreCheckDue({ ok: false, asked: 0 }, RESTORE_ASK.again - 1)).toBe(false)
    expect(restoreCheckDue({ ok: false, asked: 0 }, RESTORE_ASK.again)).toBe(true)
    expect(restoreCheckDue({ ok: true, asked: 0 }, RESTORE_ASK.again)).toBe(false)
    expect(restoreCheckDue({ ok: true, asked: 0 }, RESTORE_ASK.verify)).toBe(true)
  })
})

describe('restoreSupported', () => {
  it('asks only a bridge that adds trackers without loading the torrent', () => {
    expect(restoreSupported('0.7.3')).toBe(true)
    expect(restoreSupported('0.8.0')).toBe(true)
    expect(restoreSupported('0.7.2')).toBe(false)
    expect(restoreSupported(undefined)).toBe(false)
    expect(restoreSupported('junk')).toBe(false)
  })
})

describe('your other Motes in the file and player lines (bridge 0.9)', () => {
  it('fileWords: a Mote giving pieces is named, strangers counted apart', () => {
    const w = fileState(file({ mode: 'warm', have: 50 * MB }))
    expect(fileWords(w, { peers: 2, down: 2 * MB, mote: 'Desk' }).detail).toBe('50% · 50.0 MB of 100 MB · 2.0 MB/s from Desk and 2 peers')
    expect(fileWords(w, { peers: 0, down: 2 * MB, mote: '' }).detail).toBe('50% · 50.0 MB of 100 MB · 2.0 MB/s from your other Mote')
    expect(fileWords(w, { peers: 0, down: 0, mote: null }).detail).toBe('50% · 50.0 MB of 100 MB · waiting for peers')
    expect(fileWords(w, { peers: 0, down: 0 }).detail).toBe('50% · 50.0 MB of 100 MB · waiting for peers')
  })
  it('servingLine: from a Mote, and waiting while one gives pieces', () => {
    expect(servingLine({ source: 'peers' }, { peers: 1, down: 2 * MB, mote: 'Desk' }).text).toBe('from Desk and 1 peer at 2.0 MB/s')
    expect(servingLine({ waiting: true }, { peers: 0, down: 0, mote: 'Desk' }).text).toBe('waiting for data · from Desk')
    expect(servingLine({ waiting: true }, { peers: 0, down: 0, mote: null }).text).toBe('waiting for peers')
  })
  it('servingLine: the read split names a Mote giving pieces now, else peers', () => {
    const s = { source: 'peers', fromDisk: 0, fromPeers: 4 * MB }
    expect(servingLine(s, { peers: 0, down: MB, mote: 'Desk' }).text).toBe('from Desk at 1.0 MB/s · read 0% from cache, 100% from Desk and peers')
    expect(servingLine(s, { peers: 2, down: MB, mote: '' }).text).toBe('from your other Mote and 2 peers at 1.0 MB/s · read 0% from cache, 100% from your other Mote and peers')
    expect(servingLine(s, { peers: 2, down: MB, mote: null }).text).toBe('from 2 peers at 1.0 MB/s · read 0% from cache, 100% from peers')
    expect(servingLine(s, { peers: 2, down: MB }).text).toBe('from 2 peers at 1.0 MB/s · read 0% from cache, 100% from peers')
  })
})
