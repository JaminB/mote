import { describe, it, expect, vi } from 'vitest'
import { createChunkPlan, createStreamGuard, createSoundWatch, CORE_CHUNKS, RETRIES, MAX_LOST, exactReader, hasMetadata, headerVerdict, soundVerdict } from '../js/audioguard.js'

describe('createChunkPlan', () => {
  it('counts the runs of a converter an earlier player left loaded, and restarts in time', () => {
    const p = createChunkPlan({ chunk: 10, duration: 300, used: CORE_CHUNKS - 2 })
    expect(p.runs()).toBe(CORE_CHUNKS - 2)
    expect(p.needsRestart()).toBe(false)
    p.converted(0, 10); p.failed(1, 'convert')
    expect(p.runs()).toBe(CORE_CHUNKS)
    expect(p.needsRestart()).toBe(true)
    p.restarted()
    expect(p.runs()).toBe(0)
    expect(createChunkPlan({ chunk: 10 }).runs()).toBe(0)
  })

  it('restarts the converter well before the run that kills it', () => {
    expect(CORE_CHUNKS).toBeLessThan(121 / 2)
    const p = createChunkPlan({ chunk: 10, duration: 7200 })
    for (let i = 0; i < CORE_CHUNKS; i++) { expect(p.needsRestart()).toBe(false); p.converted(i, 10) }
    expect(p.needsRestart()).toBe(true)
    p.restarted()
    expect(p.needsRestart()).toBe(false)
  })
  it('a short or empty chunk in the middle is a gap, not the end', () => {
    const p = createChunkPlan({ chunk: 10, duration: 300 })
    expect(p.last).toBe(29)
    expect(p.converted(6, 9)).toEqual({ pad: true, last: 29 })
    expect(p.converted(9, 0)).toEqual({ pad: true, last: 29 })
    expect(p.converted(29, 4)).toEqual({ pad: false, last: 29 })
  })
  it('a sliver past a whole chunk is not a chunk of its own', () => {
    expect(createChunkPlan({ chunk: 10, duration: 300.1 }).last).toBe(29)
    expect(createChunkPlan({ chunk: 10, duration: 301 }).last).toBe(30)
    expect(createChunkPlan({ chunk: 10, duration: 0.1 }).last).toBe(0)
  })
  it('without a duration a short chunk is the only sign of the end', () => {
    for (const duration of [null, NaN, Infinity, 0]) {
      const p = createChunkPlan({ chunk: 10, duration })
      expect(p.last).toBe(Infinity)
      expect(p.converted(3, 10)).toEqual({ pad: false, last: Infinity })
      expect(p.converted(4, 5)).toEqual({ pad: false, last: 4 })
      expect(p.converted(5, 0)).toEqual({ pad: false, last: 4 })
    }
  })
  it('without a duration a gap is silence, and the sound after it still comes', () => {
    const p = createChunkPlan({ chunk: 10 })
    p.converted(2, 10)
    expect(p.converted(3, 0, 1, true)).toEqual({ pad: true, last: Infinity })
    expect(p.converted(4, 10)).toEqual({ pad: false, last: Infinity })
    expect(p.converted(5, 0)).toEqual({ pad: false, last: 4 })
  })
  it('without a duration, a chunk before what the film surely has is not the end, empty or short', () => {
    const p = createChunkPlan({ chunk: 10, until: 45 })
    expect(p.converted(2, 0)).toEqual({ pad: true, last: Infinity })
    expect(p.converted(3, 4)).toEqual({ pad: true, last: Infinity })
    expect(p.converted(4, 0)).toEqual({ pad: true, last: Infinity }) // the last index entry, at 45 s, is in it
    expect(p.converted(5, 0)).toEqual({ pad: false, last: 4 })
  })
  it('a run of several chunks across what the film surely has ends no earlier than that', () => {
    const p = createChunkPlan({ chunk: 2, until: 25 }) // in chunk 12
    expect(p.converted(5, 0, 5)).toEqual({ pad: true, last: Infinity })
    expect(p.converted(10, 0, 5)).toEqual({ pad: true, last: 12 })
    expect(p.converted(10, 1, 5)).toEqual({ pad: true, last: 12 })
    expect(p.converted(10, 7, 5)).toEqual({ pad: false, last: 13 })
    expect(p.converted(10, 10, 5)).toEqual({ pad: false, last: Infinity })
    expect(p.converted(13, 0, 5)).toEqual({ pad: false, last: 12 })
  })
  it('a crash is retried in a fresh converter, then costs one chunk of silence', () => {
    const p = createChunkPlan({ chunk: 10, duration: 300 })
    p.converted(0, 10)
    for (let i = 0; i < RETRIES; i++) expect(p.failed(1, 'convert')).toEqual({ act: 'retry', delay: 0, restart: true })
    expect(p.failed(1, 'convert')).toEqual({ act: 'silence', restart: true })
  })
  it('gives up when nothing ever converts, or too much in a row is lost', () => {
    const none = createChunkPlan({ chunk: 10, duration: 300 })
    for (let i = 0; i < RETRIES; i++) none.failed(0, 'convert')
    expect(none.failed(0, 'convert')).toEqual({ act: 'fail' })
    expect(createChunkPlan({ chunk: 10, duration: 300 }).failed(0, 'fatal')).toEqual({ act: 'fail' })
    const lose = (p, i) => { for (let n = 0; n < RETRIES; n++) p.failed(i, 'convert'); return p.failed(i, 'convert').act }
    const p = createChunkPlan({ chunk: 10, duration: 900 })
    p.converted(0, 10)
    for (let i = 1; i < MAX_LOST; i++) expect(lose(p, i)).toBe('silence')
    p.converted(MAX_LOST, 10) // one good chunk starts the count over
    for (let i = 1; i < MAX_LOST; i++) expect(lose(p, 20 + i)).toBe('silence')
    expect(lose(p, 40)).toBe('fail')
  })
  it('missing bytes are waited for, however long it takes', () => {
    const p = createChunkPlan({ chunk: 10, duration: 300 })
    const d = Array.from({ length: 12 }, () => p.failed(3, 'read'))
    expect(d.every(x => x.act === 'retry' && !x.restart)).toBe(true)
    expect(d.slice(0, 3).map(x => x.delay)).toEqual([500, 1000, 2000])
    expect(d.at(-1).delay).toBe(15000)
    // and none of that waiting uses up the chunk's conversions
    p.converted(0, 10)
    for (let i = 0; i < RETRIES; i++) expect(p.failed(3, 'convert').act).toBe('retry')
    expect(p.failed(3, 'convert').act).toBe('silence')
  })
})

describe('createChunkPlan: runs of several cells', () => {
  const plan = (o = {}) => createChunkPlan({ chunk: 2, duration: 300, ...o })
  it('restarts the converter by runs, not by cells', () => {
    const p = plan({ duration: 7200 })
    for (let i = 0; i < CORE_CHUNKS; i++) { expect(p.needsRestart()).toBe(false); p.converted(i * 5, 10, 5) }
    expect(p.runs()).toBe(CORE_CHUNKS)
    expect(p.needsRestart()).toBe(true)
  })
  it('the duration names the last cell, a sliver past it none', () => {
    expect(plan().last).toBe(149)
    expect(plan({ duration: 300.1 }).last).toBe(149)
    expect(plan({ duration: 300.5 }).last).toBe(150)
  })
  it('without a duration a short run ends the sound at the cell it reached', () => {
    const p = plan({ duration: null })
    expect(p.converted(10, 9.9, 5)).toEqual({ pad: false, last: Infinity })
    expect(p.converted(15, 5, 5)).toEqual({ pad: false, last: 17 })
    expect(p.converted(15, 0.1, 5).last).toBe(15)
    expect(p.converted(15, 0, 5).last).toBe(14)
  })
  it('gives up after a minute of lost sound, however short the runs', () => {
    const lose = (p, i, n) => { for (let k = 0; k < RETRIES; k++) p.failed(i, 'convert', n); return p.failed(i, 'convert', n).act }
    for (const [n, runs] of [[1, 30], [5, 6]]) {
      const p = plan(); p.converted(0, 2)
      for (let i = 1; i < runs; i++) expect(lose(p, i * n, n)).toBe('silence')
      expect(lose(p, runs * n, n)).toBe('fail')
    }
  })
})

describe('createChunkPlan: a run whose sound is not taken', () => {
  it('counts for the leak and for nothing else', () => {
    const p = createChunkPlan({ chunk: 2 })
    p.again(); p.again()
    expect(p.runs()).toBe(2); expect(p.last).toBe(Infinity)
    expect(p.converted(0, 2)).toEqual({ pad: false, last: Infinity })
  })
})

describe('headerVerdict: what the header says about the sound', () => {
  const none = () => false
  it.each([[['A_EAC3']], [['A_AC3']], [['A_AC3/BSID9']], [['A_DTS']], [['A_DTS/LOSSLESS']], [['A_TRUEHD']], [['A_MLP']], [['A_AC3', 'A_EAC3', 'A_DTS']]])('%j: silent where the browser plays none of them', codecs => {
    expect(headerVerdict(codecs, none)).toBe('silent')
  })
  it('one track that may play is enough to ask by playing: the browser skips to it', () => {
    for (const c of [['A_AC3', 'A_AAC'], ['A_AAC', 'A_AC3'], ['A_OPUS'], ['A_EAC3', 'A_NEW'], ['A_AC3', ''], ['A_AC3X']]) expect(headerVerdict(c, none), c.join()).toBeNull()
  })
  it('no audio track, or a header that does not say, is not "silent"', () => {
    expect(headerVerdict([], none)).toBeNull()
    expect(headerVerdict(null, none)).toBeNull()
  })
  it('believes a browser that says it plays the codec, in any container', () => {
    const asked = []
    const can = mime => { asked.push(mime); return mime === 'video/mp4; codecs="ec-3"' }
    expect(headerVerdict(['A_EAC3'], can)).toBeNull()
    expect(headerVerdict(['A_AC3'], can)).toBe('silent')
    expect(headerVerdict(['A_AC3', 'A_EAC3'], can)).toBeNull()
    expect(asked).toContain('audio/mp4; codecs="ac-3"')
    expect(headerVerdict(['A_DTS'], m => m.includes('dtse'))).toBeNull()
  })
})

describe('soundVerdict: the header first, the probe when that gives no answer or the film is there', () => {
  const stuck = () => new Promise(() => {})
  const later = (v, ms) => new Promise(resolve => setTimeout(() => resolve(v), ms))
  it('takes the header\'s "silent" and never probes', async () => {
    const probe = vi.fn()
    expect(await soundVerdict({ header: async () => 'silent', probe, ready: stuck() })).toBe('silent')
    await later(null, 5)
    expect(probe).not.toHaveBeenCalled()
  })
  it('does not probe while nothing of the film comes: only the header is read', async () => {
    const player = new AbortController(); const probe = vi.fn()
    const verdict = soundVerdict({ header: stuck, probe, ready: stuck(), signal: player.signal })
    await later(null, 20)
    expect(probe).not.toHaveBeenCalled()
    player.abort()
    expect(await verdict).toBe('unknown')
  })
  it('a header read that hangs costs nothing once the film is there, and is stopped', async () => {
    let head
    expect(await soundVerdict({ header: s => { head = s; return stuck() }, probe: async () => 'ok', ready: Promise.resolve(true) })).toBe('ok')
    expect(head.aborted).toBe(true)
  })
  it('a header that comes while the probe runs is taken, and stops the probe', async () => {
    let probe
    expect(await soundVerdict({ header: () => later('silent', 10), probe: s => { probe = s; return stuck() }, ready: Promise.resolve(true) })).toBe('silent')
    expect(probe.aborted).toBe(true)
  })
  it('leaves it to one probe when the header does not know, or cannot be read', async () => {
    const probe = vi.fn(async () => 'silent')
    expect(await soundVerdict({ header: async () => null, probe: async () => 'unknown', ready: stuck() })).toBe('unknown')
    expect(await soundVerdict({ header: async () => { throw new Error('peers gone') }, probe, ready: later(true, 1) })).toBe('silent')
    expect(probe).toHaveBeenCalledTimes(1)
  })
  it('a probe that cannot tell gives the header a little longer, not for ever', async () => {
    const probe = async () => 'unknown'; const ready = Promise.resolve(true)
    expect(await soundVerdict({ header: () => later('silent', 20), probe, ready })).toBe('silent')
    expect(await soundVerdict({ header: () => later(null, 5), probe, ready })).toBe('unknown')
    expect(await soundVerdict({ header: stuck, probe, ready, wait: 10 })).toBe('unknown')
  })
  it('ends, and stops both, when the player closes', async () => {
    const player = new AbortController(); const seen = []
    const stalled = s => { seen.push(s); return stuck() }
    const verdict = soundVerdict({ header: stalled, probe: stalled, ready: Promise.resolve(true), signal: player.signal })
    await later(null, 5)
    player.abort()
    expect(await verdict).toBe('unknown')
    expect(seen.map(s => s.aborted)).toEqual([true, true])
    expect(await soundVerdict({ header: stalled, probe: stalled, ready: stuck(), signal: player.signal })).toBe('unknown')
    expect(seen.length).toBe(2) // closed already: nothing is asked
  })
})

describe('hasMetadata: waiting for a film that may never load', () => {
  const media = (o = {}) => Object.assign(new EventTarget(), { readyState: 0, error: null }, o)
  it('is there, or comes', async () => {
    expect(await hasMetadata(media({ readyState: 1 }))).toBe(true)
    const v = media(); const wait = hasMetadata(v, new AbortController().signal)
    v.dispatchEvent(new Event('loadedmetadata'))
    expect(await wait).toBe(true)
  })
  it('goes on after an error event that is not about the file', async () => {
    const v = media(); const wait = hasMetadata(v)
    v.dispatchEvent(new Event('error')) // a WebView's own poster did not load
    v.dispatchEvent(new Event('loadedmetadata'))
    expect(await wait).toBe(true)
  })
  it('ends when the element fails, before or during the wait, or when nobody waits any more', async () => {
    expect(await hasMetadata(media({ error: { code: 4 } }))).toBe(false)
    const v = media(); const wait = hasMetadata(v)
    v.error = { code: 4 }; v.dispatchEvent(new Event('error'))
    expect(await wait).toBe(false)
    const stop = new AbortController(); const left = hasMetadata(media(), stop.signal)
    stop.abort()
    expect(await left).toBe(false)
    expect(await hasMetadata(media({ readyState: 1 }), stop.signal)).toBe(false)
  })
})

describe('exactReader', () => {
  it('with a time limit it asks once, and hands the limit on', async () => {
    const read = vi.fn(async () => new Uint8Array(1))
    await expect(exactReader(read)(0, 3, { ms: 50 })).rejects.toMatchObject({ kind: 'read' })
    expect(read.mock.calls).toEqual([[0, 3, { ms: 50 }]])
  })
  it('passes a whole read through', async () => {
    const read = exactReader(async (s, n) => new Uint8Array(n).fill(s))
    expect(await read(7, 3)).toEqual(Uint8Array.from([7, 7, 7]))
  })

  it('hands its options to the read, every time', async () => {
    const seen = []; const options = { signal: 1 }; let calls = 0
    await exactReader(async (s, n, o) => { seen.push(o); return new Uint8Array(++calls === 1 ? 0 : n) })(0, 2, options)
    expect(seen).toEqual([options, options])
  })

  it('tries a short read again, and fails as a read the plan waits out', async () => {
    let calls = 0
    const once = exactReader(async (s, n) => new Uint8Array(++calls === 1 ? n - 1 : n))
    expect((await once(0, 10)).length).toBe(10)
    expect(calls).toBe(2)
    calls = 0
    const never = exactReader(async (s, n) => { calls++; return new Uint8Array(n - 1) })
    await expect(never(0, 10)).rejects.toMatchObject({ kind: 'read', message: expect.stringContaining('stalled') })
    expect(calls).toBe(3)
    expect(createChunkPlan({ chunk: 10, duration: 100 }).failed(0, 'read').act).toBe('retry')
  })

  it('turns a failed read into a read fault, and lets a cancelled one through as it is', async () => {
    await expect(exactReader(async () => { throw new Error('peers gone') })(0, 1)).rejects.toMatchObject({ kind: 'read', message: 'peers gone' })
    await expect(exactReader(async () => { throw 'odd' })(0, 1)).rejects.toMatchObject({ kind: 'read', message: 'odd' })
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' })
    await expect(exactReader(async () => { throw abort })(0, 1)).rejects.toBe(abort)
  })
})

describe('createStreamGuard', () => {
  it('reloads a stream that stops without an error, less and less often', () => {
    const g = createStreamGuard({ first: 10, max: 30 })
    const at = []
    g.sample({ t: 1, playing: true, now: 0 }); g.sample({ t: 2, playing: true, now: 1 })
    for (let now = 2; now < 100; now++) if (g.sample({ t: 2, playing: true, now })) at.push(now)
    expect(at).toEqual([11, 31, 61, 91])
    g.sample({ t: 3, playing: true, now: 100 })
    expect(g.sample({ t: 3, playing: true, now: 109 })).toBe(false)
    expect(g.sample({ t: 3, playing: true, now: 110 })).toBe(true)
  })
  it('leaves a paused or held element alone, and counts from when it plays again', () => {
    const g = createStreamGuard({ first: 10 })
    g.sample({ t: 1, playing: true, now: 0 })
    expect(g.sample({ t: 1, playing: false, now: 50 })).toBe(false)
    expect(g.sample({ t: 1, playing: true, now: 60 })).toBe(false)
    expect(g.sample({ t: 1, playing: true, now: 69 })).toBe(false)
    expect(g.sample({ t: 1, playing: true, now: 70 })).toBe(true)
  })
  it('an error is retried only once it had been playing, and only a few times without progress', () => {
    const g = createStreamGuard({ errors: 2 })
    expect(g.error()).toBe(null) // a format the browser cannot play
    expect(g.played).toBe(false)
    g.sample({ t: 5, playing: true, now: 0 }); g.sample({ t: 1, playing: true, now: 1 })
    expect([g.played, g.place]).toEqual([false, 0]) // moving back is not playing
    g.sample({ t: 2, playing: true, now: 2 })
    expect([g.error(), g.error(), g.error()]).toEqual([1000, 2000, null])
    g.sample({ t: 0, playing: true, now: 3 }); g.sample({ t: 60, playing: true, now: 4 })
    expect(g.place).toBe(2)
    expect(g.error()).toBe(null) // going back to its place after a reload is not progress
    g.sample({ t: 61, playing: true, now: 5 })
    expect(g.error()).toBe(1000)
  })
})

describe('createSoundWatch', () => {
  const run = (w, from, n, bytes, duration = 1000) => Array.from({ length: n }, (_, i) => w.sample({ t: from + i, bytes: bytes(i), duration })).filter(Boolean)
  it('says nothing while sound is being decoded', () => {
    expect(run(createSoundWatch(), 0, 100, i => i * 10)).toEqual([])
  })
  it('sound gone: a nudge, then converting', () => {
    const w = createSoundWatch({ quiet: 10 })
    run(w, 0, 5, i => i)
    expect(run(w, 5, 11, () => 4)).toEqual(['nudge'])
    expect(run(w, 16, 11, () => 4)).toEqual(['convert'])
  })
  it('a nudge that worked is forgotten', () => {
    const w = createSoundWatch({ quiet: 10 })
    run(w, 0, 12, () => 4)
    run(w, 12, 3, i => 5 + i)
    expect(run(w, 15, 12, () => 7)).toEqual(['nudge'])
  })
  it('seeks and pauses are not silence, nor is a soundtrack that ends before the picture', () => {
    const w = createSoundWatch({ quiet: 10 })
    expect([0, 100, 200, 200, 200, 50].map(t => w.sample({ t, bytes: 1, duration: 1000 })).filter(Boolean)).toEqual([])
    expect(run(createSoundWatch({ quiet: 10 }), 950, 40, () => 1)).toEqual([])
    expect(run(createSoundWatch({ quiet: 10 }), 950, 12, () => 1, NaN)).toEqual(['nudge'])
  })
})
