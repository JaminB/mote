// The plugin in Mote's real host (its RPC limits, time limits and view check), with a faked network.
import { test, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { runPlugin, fakeDeps, readPluginDir } from '../../../test/pluginkit.js'
import { check } from '../../../js/plugin-view.js'

const H = 'a'.repeat(40)
const SRT = '1\n00:00:01,000 --> 00:00:02,000\nHello\n'
const media = { title: 'Sintel', imdb: 'tt1727587', file: 'Sintel.mkv' }
const LIST = JSON.stringify({ subtitles: [{ id: 'a', url: 'https://subs5.strem.io/a', lang: 'eng', subtitleFileName: 'Sintel.srt' }] })

async function open (file) {
  const deps = fakeDeps()
  deps.video = { h: H, i: 0 }
  deps.net = { bridge: () => null, fetch: async url => new Response(url.includes('subs5') ? file : LIST) }
  let track = null
  deps.player.subtitles.set = (pid, t) => { track = t; return true }
  const p = await runPlugin(readPluginDir(fileURLToPath(new URL('..', import.meta.url))), { deps })
  const args = x => ({ panel: 'subtitles', h: H, i: 0, media, showing: track && { label: track.label, offset: track.offset }, ...x })
  const view = async () => JSON.stringify(check(await p.call('view', args({ path: '', query: {} })), { hosts: [], assets: new Set(), perms: new Set() }))
  return {
    view,
    // the search answers in the background
    found: () => expect.poll(view).toMatch(/1 found/),
    press: (event, value) => p.call('event', args({ event, value, values: null })),
    state: () => p.host.list()[0].state,
    track: () => track,
    close: () => p.close()
  }
}

test('search, use, and the track reaches the video', async () => {
  const p = await open(SRT)
  try {
    await p.found()
    await p.press('use', 'stremio:a')
    expect(p.track()).toMatchObject({ label: 'Sintel.srt', lang: 'en', offset: 0, cues: [{ start: 1, end: 2, text: 'Hello' }] })
    expect(await p.view()).toMatch(/showing now/)
  } finally { p.close() }
})

test('a file larger than Mote takes is refused, and the plugin keeps running', async () => {
  const p = await open(SRT.repeat(14000))
  try {
    await p.found()
    await p.press('use', 'stremio:a')
    expect(await p.view()).toMatch(/too large/)
    expect([p.state(), p.track()]).toEqual(['running', null])
  } finally { p.close() }
})
