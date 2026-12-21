import { test, vi, afterEach } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
afterEach(() => { vi.useRealTimers() })

const URL1 = 'https://subs5.strem.io/en/1'
const media = { title: 'Sintel', imdb: 'tt1727587', file: 'Sintel.mkv' }
const at = { panel: 'subtitles', h: 'a'.repeat(40), i: 0, media, showing: null }
const tick = () => new Promise(resolve => setImmediate(resolve))

/** The plugin loaded afresh over a fake host. */
function load ({ fetch, setError, settings = { language: 'en', hearing: 'avoid' } } = {}) {
  const log = { set: [], offset: [], clear: 0, refresh: 0, fetched: [], active: 0 }
  const kv = new Map()
  const host = { setError, log, kv, settings, on: {} }
  globalThis.mote = {
    on: async (name, fn) => { host.on[name] = fn },
    settings: { get: async () => host.settings },
    storage: { get: async k => kv.get(k) ?? null, set: async (k, v) => { kv.set(k, structuredClone(v)) }, delete: async k => { kv.delete(k) }, keys: async () => [...kv.keys()] },
    ui: { refresh: async () => { log.refresh++ } },
    net: {
      fetch: async req => {
        // as Mote does
        if (log.active >= 2) throw new Error('more than 2 requests at once')
        log.active++
        log.fetched.push(req.url)
        try { const r = fetch && await fetch(req); if (r) return r } finally { log.active-- }
        if (req.as === 'bytes') return { status: 200, truncated: false, body: new TextEncoder().encode('subtitle text') }
        return { status: 200, body: JSON.stringify({ subtitles: [{ id: '1', url: URL1, lang: 'eng', subtitleFileName: 'Sintel.srt' }] }) }
      }
    },
    player: {
      subtitles: {
        set: async t => { if (host.setError) throw Object.assign(new Error('no'), { code: host.setError }); log.set.push(t); return { cues: 1, dropped: 0 } },
        offset: async s => { log.offset.push(s) },
        clear: async () => { log.clear++ }
      }
    }
  }
  delete require.cache[require.resolve('../main.js')]
  return { ...host, host, plugin: require('../main.js') }
}
const view = async (p, x) => JSON.stringify(await p.view({ ...at, ...x }))
const showing = { showing: { label: 'x', offset: 0 } }

test('opening searches in the background, and a press shows and remembers the subtitles', async () => {
  const { plugin, log } = load()
  assert.match(await view(plugin), /Searching/)
  await tick()
  assert.equal(log.refresh, 1)
  assert.match(await view(plugin), /1 found/)
  await plugin.event({ ...at, event: 'edit' })
  assert.match(await view(plugin), /"form"/)
  await plugin.event({ ...at, event: 'use', value: 'stremio:1' })
  assert.deepEqual(log.set, [{ h: at.h, i: 0, text: 'subtitle text', label: 'Sintel.srt', lang: 'en', offset: 0 }])
  assert.match(await view(plugin, showing), /showing now/)
  await plugin.event({ ...at, ...showing, event: 'shift', value: 0.5 })
  await plugin.event({ ...at, ...showing, event: 'shift', value: -0.1 })
  assert.deepEqual(log.offset, [0.5, 0.4])
  // the video was closed and opened again: the track is gone, the memory is not
  const again = await view(plugin)
  assert.doesNotMatch(again, /showing now/)
  assert.match(again, /use again/)
  await plugin.event({ ...at, event: 'again' })
  assert.equal(log.set[1].offset, 0.4)
  await plugin.event({ ...at, ...showing, event: 'off' })
  assert.equal(log.clear, 1)
  await plugin.event({ ...at, event: 'forget' })
  assert.doesNotMatch(await view(plugin), /use again/)
})

test('a download that outlasts the press is kept for the next one', async () => {
  const { plugin, host, log } = load({ setError: 'activation' })
  await view(plugin); await tick()
  await plugin.event({ ...at, event: 'use', value: 'stremio:1' })
  assert.match(await view(plugin), /Press the button once more/)
  host.setError = null
  await plugin.event({ ...at, event: 'use', value: 'stremio:1' })
  assert.equal(log.set.length, 1)
  assert.equal(log.fetched.filter(u => u === URL1).length, 1)
})

test('failures end up in the panel', async () => {
  const { plugin, host } = load({ fetch: async req => req.as === 'bytes' ? { status: 429 } : null })
  await view(plugin); await tick()
  await plugin.event({ ...at, event: 'use', value: 'stremio:1' })
  assert.match(await view(plugin), /limiting requests/)
  const second = load({ setError: 'not-found' })
  await view(second.plugin); await tick()
  await second.plugin.event({ ...at, event: 'use', value: 'stremio:1' })
  assert.match(await view(second.plugin), /video changed/)
  assert.equal(host.setError, undefined)
})

test('a search for another video or a newer search drops the late answer', async () => {
  let release
  const held = new Promise(resolve => { release = resolve })
  let n = 0
  const { plugin, log } = load({ fetch: async () => { if (n++ === 0) { await held; return { status: 200, body: JSON.stringify({ subtitles: [{ id: 'late', url: URL1, lang: 'eng', subtitleFileName: 'LATE' }] }) } } return null } })
  await view(plugin)
  await view(plugin, { i: 1 })
  await tick()
  release()
  await tick()
  assert.equal(log.refresh, 1)
  assert.doesNotMatch(await view(plugin, { i: 1 }), /LATE/)
})

test('the form and a picked title start a new search', async () => {
  const { plugin, log } = load({ fetch: async req => req.url.includes('/catalog/') ? { status: 200, body: JSON.stringify({ metas: [{ id: 'tt0000001', name: 'Another' }] }) } : null })
  await view(plugin); await tick()
  await plugin.event({ ...at, event: 'find', values: { title: 'Unclear', lang: 'en' } })
  await tick()
  assert.match(await view(plugin), /which one is it/)
  await plugin.event({ ...at, event: 'pick', value: 'tt9999999' }) // not offered: ignored
  await plugin.event({ ...at, event: 'pick', value: 'tt0000001' })
  await tick()
  assert.ok(log.fetched.at(-1).endsWith('/subtitles/movie/tt0000001.json'))
  await plugin.event({ ...at, event: 'find', values: { title: ' ' } })
  assert.match(await view(plugin), /Enter a title/)
})

const answer = subtitles => ({ status: 200, body: JSON.stringify({ subtitles }) })
const row = (id, lang = 'eng', name = id) => ({ id, url: 'https://subs5.strem.io/' + id, lang, subtitleFileName: name })
const text = s => ({ status: 200, truncated: false, body: new TextEncoder().encode(s) })
function gate () { let open; const wait = new Promise(resolve => { open = resolve }); return { wait, open } }

test('a slow download ends the call in time, says so, and is ready for the next press', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const g = gate()
  const { plugin, log } = load({ fetch: async req => { if (req.as === 'bytes') { await g.wait; return text('late text') } } })
  await view(plugin); await tick()
  const press = plugin.event({ ...at, event: 'use', value: 'stremio:1' })
  await tick()
  assert.match(await view(plugin), /downloading\.\.\./)
  vi.advanceTimersByTime(4000)
  await press // Mote stops a plugin that takes 10 seconds
  assert.equal(log.set.length, 0)
  g.open(); await tick()
  assert.match(await view(plugin), /Press the button once more/)
  await plugin.event({ ...at, event: 'use', value: 'stremio:1' })
  assert.equal(log.set[0].text, 'late text')
})

test('the newest press decides what is shown', async () => {
  const gates = { a: gate(), b: gate() }
  const { plugin, log } = load({ fetch: async req => { if (req.as !== 'bytes') return answer([row('a'), row('b')]); const id = req.url.at(-1); await gates[id].wait; return text(id) } })
  await view(plugin); await tick()
  const a = plugin.event({ ...at, event: 'use', value: 'stremio:a' })
  await tick()
  const b = plugin.event({ ...at, event: 'use', value: 'stremio:b' })
  await tick()
  gates.a.open(); await a
  gates.b.open(); await b
  assert.deepEqual(log.set.map(s => s.text), ['b'])
})

test('quick searches keep to two requests, and only the newest is shown', async () => {
  const gates = []
  const { plugin, log } = load({ fetch: async () => { const g = gate(); const n = gates.push(g); await g.wait; return answer([row('n' + n)]) } })
  await view(plugin)
  await tick()
  for (let i = 0; i < 3; i++) { await plugin.event({ ...at, event: 'find', values: { title: 'Sintel', lang: 'en' } }); await tick() }
  assert.equal(log.fetched.length, 2)
  gates[0].open(); await tick()
  gates[1].open(); await tick()
  gates.at(-1).open(); await tick()
  assert.equal(log.fetched.length, 3) // the search in the middle never asked
  const shown = await view(plugin)
  assert.match(shown, /"n3"/)
  assert.doesNotMatch(shown, /"n1"|"n2"|at once/)
})

test('the settings and the form choose the language, and a changed setting is noticed', async () => {
  const rows = [row('e'), row('s', 'spa'), row('f', 'fre'), row('h', 'eng', 'x.SDH.srt')]
  const { plugin, host } = load({ settings: { language: 'es', hearing: 'prefer' }, fetch: async () => answer(rows) })
  await view(plugin); await tick()
  assert.match(await view(plugin), /Spanish: 1 found/)
  await plugin.event({ ...at, event: 'find', values: { title: 'Sintel', lang: 'en' } }); await tick()
  const en = await view(plugin)
  assert.ok(en.indexOf('SDH') < en.indexOf('"e"'))
  host.settings = { language: 'fr' }
  host.on.settings()
  await view(plugin); await tick()
  assert.match(await view(plugin), /French: 1 found/)
})

test('a track this run did not put up can still be moved and turned off', async () => {
  const { plugin, log } = load()
  const there = { showing: { label: 'Sintel.en', offset: 1 } }
  assert.match(await view(plugin, there), /showing now.*1\.0 s later.*turn off/)
  await plugin.event({ ...at, ...there, event: 'shift', value: 0.5 })
  assert.deepEqual(log.offset, [1.5])
  await plugin.event({ ...at, ...there, event: 'off' })
  assert.equal(log.clear, 1)
})

test('quick timing presses all count', async () => {
  const { plugin, log } = load()
  const there = { showing: { label: 'x', offset: 0 } }
  await view(plugin, there)
  const g = gate()
  const offsets = globalThis.mote.player.subtitles
  let fail = false
  offsets.offset = async s => { log.offset.push(s); await g.wait; if (fail) throw new Error('no') }
  const presses = [0.1, 0.1, 0.5].map(value => plugin.event({ ...at, ...there, event: 'shift', value }))
  await tick()
  g.open()
  await Promise.all(presses)
  assert.deepEqual(log.offset, [0.1, 0.2, 0.7])
  assert.match(await view(plugin, there), /0\.7 s later/)
  // one that fails is not counted by the next
  fail = true
  await plugin.event({ ...at, ...there, event: 'shift', value: 0.5 })
  fail = false
  await plugin.event({ ...at, ...there, event: 'shift', value: 0.1 })
  assert.equal(log.offset.at(-1), 0.8)
})

test('timing stays within what Mote takes', async () => {
  const { plugin, log } = load()
  await plugin.event({ ...at, showing: { label: 'x', offset: 599.9 }, event: 'shift', value: 0.5 })
  assert.deepEqual(log.offset, [600])
})

test('an extra is not searched as the film until asked', async () => {
  const { plugin, log } = load()
  assert.match(await view(plugin, { media: { ...media, type: 'extra' } }), /looks like an extra.*"form"/)
  assert.equal(log.fetched.length, 0)
})

test('a picked title can be taken back', async () => {
  const metas = [{ id: 'tt0000001', name: 'Sintel', releaseInfo: '1999' }, { id: 'tt0000002', name: 'Sintel', releaseInfo: '2010' }]
  const { plugin, log } = load({ fetch: async req => req.url.includes('/catalog/') ? { status: 200, body: JSON.stringify({ metas }) } : null })
  await view(plugin, { media: { title: 'Sintel' } }); await tick()
  await plugin.event({ ...at, event: 'pick', value: 'tt0000001' }); await tick()
  assert.match(await view(plugin), /1 found/)
  await plugin.event({ ...at, event: 'unpick' }); await tick()
  assert.match(await view(plugin), /which one is it/)
  assert.ok(log.fetched.at(-1).includes('/catalog/'))
})

test('opening another video while the first is still being opened leaves the newer one', async () => {
  const { plugin } = load()
  const first = gate()
  const get = globalThis.mote.storage.get
  globalThis.mote.storage.get = async k => { if (k.endsWith(':0')) await first.wait; return get(k) }
  const slow = view(plugin)
  await view(plugin, { i: 1, media: { title: 'Second' } }); await tick()
  first.open(); await slow; await tick()
  await plugin.event({ ...at, i: 1, media: { title: 'Changed' }, event: 'edit' })
  assert.match(await view(plugin, { i: 1, media: { title: 'Changed' } }), /Second/) // its state was not replaced
})
