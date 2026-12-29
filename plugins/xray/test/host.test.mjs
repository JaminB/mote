// The plugin in Mote's real host (its RPC limits, time limits and view check), with faked sites.
import { test, expect } from 'vitest'
import { world, sintel, pioneer, sites, MANIFEST, sparql } from './world.mjs'

const using = async (o, fn) => { const w = await world(o); try { await fn(w) } finally { w.close() } }
const count = (s, x) => s.split(x).length - 1

test('Sintel: the cast with characters, who made it, what to read, in at most 4 requests', () => using({}, async w => {
  const p = w.panel(sintel)
  expect(await p.text()).toContain('Looking up Sintel…')
  const v = await p.done()
  expect(v).toContain('"title":"Halina Reijn"')
  expect(v).toContain('"subtitle":"as Sintel"')
  expect(v).toContain('"meta":["voice"]')
  expect(v).toContain('120px-Halina_Reijn-66123_(cropped).jpg')
  expect(v).toMatch(/made by.*Colin Levy.*director/)
  expect(w.log.length).toBeLessThanOrEqual(4)
  await p.press('tab', 'about')
  const a = await p.text()
  expect(a).toContain('Sintel is a 2010 animated fantasy short film.')
  expect(a).toContain('set in: Ishtar')
  expect(a).toContain('more to read')
  expect(a).not.toContain('THE-ENDING')
  // every address asked is one the manifest names, and none of the two that answer with a redirect
  for (const u of w.log) { expect(MANIFEST.hosts).toContain(new URL(u).host); expect(u).not.toMatch(/lookup\/shows|Special:FilePath/) }
}))

test('a story is shown only after a second press, and only until the panel closes', () => using({}, async w => {
  const p = w.panel(sintel)
  await p.done()
  await p.press('tab', 'about')
  const at = /"title":"Plot".*?"value":(\d+)/.exec(await p.text())[1]
  await p.press('read', +at)
  const asks = await p.text()
  expect(asks).toContain('This tells the whole story.')
  expect(asks).not.toContain('THE-ENDING')
  await p.press('reveal')
  expect(await p.done()).toContain('THE-ENDING')
  await p.press('back')
  await p.press('read', +/"title":"Production".*?"value":(\d+)/.exec(await p.text())[1])
  expect(await p.text()).not.toContain('Paragraph number 7')
  await p.press('more')
  expect(await p.text()).toContain('Paragraph number 8')
}))

test('Pioneer One, episode 2, in the player: its guests, no summary before a press, nothing of a later episode', () => using({}, async w => {
  const p = w.panel(pioneer)
  await p.done()
  await expect.poll(() => p.text()).toContain('Guest Two')
  await expect.poll(() => w.log.some(u => u.includes('309252/guestcast'))).toBe(true) // the next one is fetched ahead
  const v = await p.text()
  expect(v).toContain('Pioneer One · S1 E2 · The Man from Mars')
  expect(v).toContain('"subtitle":"as Tom Taylor"')
  await p.press('tab', 'about')
  const a = await p.text()
  expect(a).toContain('what happens in this episode')
  for (const s of ['SUMMARY', 'LATER', 'GUEST-THREE']) expect(v + a).not.toContain(s)
  await p.press('read', 'episode')
  expect(await p.text()).not.toContain('SUMMARY')
  await p.press('reveal')
  const told = await p.done()
  expect(told).toContain('SUMMARY-TWO')
  expect(told).not.toContain('SUMMARY-THREE')
}))

test('on a show page the screen is about the show, not an episode', () => using({}, async w => {
  const p = w.panel(pioneer, { at: 'item', panel: 'facts-item' })
  const v = await p.done()
  expect(v).toContain('"text":"Pioneer One"')
  expect(v).not.toMatch(/in this episode|S1 E2/)
}))

test('what was looked up is drawn at once the next time, also after a restart, with no request', () => using({}, async w => {
  await w.panel(sintel).done()
  await expect.poll(async () => (await w.kv().get('ix' + 0) || []).length + (await w.kv().get('ix1') || []).length + (await w.kv().get('ix2') || []).length + (await w.kv().get('ix3') || []).length).toBe(1)
  await w.host.stop(w.id, 'test')
  await w.host.start?.(w.id)
  const n = w.log.length
  const v = await w.panel(sintel).text()
  expect(v).toContain('Halina Reijn')
  expect(v).toContain('Colin Levy')
  expect(v).not.toContain('Looking up')
  expect(w.log.length).toBe(n)
}))

test('two of one name: the user is asked, the choice holds for every file of the title, and can be undone', () => using({
  over: [[/cinemeta/, { metas: [{ imdb_id: 'tt1727587', name: 'Sintel', releaseInfo: '2010' }, { imdb_id: 'tt9999999', name: 'Sintel', releaseInfo: '2010' }] }]]
}, async w => {
  const media = { ...sintel, imdb: null }
  const p = w.panel(media)
  const v = await p.done()
  expect(v).toContain('Several titles are called Sintel. Which one is it?')
  expect(count(v, '"this one"')).toBe(2)
  await p.press('pick', 'tt1727587')
  expect(await p.done()).toContain('Halina Reijn')
  const other = w.panel(media, { h: 'b'.repeat(40), i: 3 })
  expect(await other.text()).toContain('Halina Reijn')
  await other.press('fix')
  expect(await other.text()).toContain('Matched to Sintel (2010), tt1727587.')
  await other.press('auto')
  expect(await other.done()).toContain('Which one is it?')
}))

test('an extra and a file Mote knows nothing about ask nobody', () => using({}, async w => {
  const x = await w.panel({ type: 'extra', title: 'Making of' }).text()
  expect(x).toContain('This is an extra, not the film or episode itself.')
  expect(x).toContain('title or IMDb id')
  expect(await w.panel({}, { i: 2 }).text()).toContain('Mote does not know what this is. Enter a title or an IMDb id.')
  expect(w.log).toEqual([])
  const p = w.panel({ type: 'extra', title: 'Making of' })
  await p.view()
  await p.press('find', null, { title: 'tt1727587' })
  expect(await p.done()).toContain('Halina Reijn')
}))

test('a film Cinemeta does not find is looked for at Wikidata, by its exact name only', () => using({
  over: [[/cinemeta/, { metas: [{ imdb_id: 'tt9999999', name: "Sintel's", releaseInfo: '2010' }, { imdb_id: 'tt9999998', name: 'Sintel', releaseInfo: '1994' }] }], [/sparql.*rdfs/, sparql([{ i: 'x', tt: 'tt1727587', d: '2010-09-27T00:00:00Z' }, { i: 'x', tt: 'tt1727587', d: '2012-01-01T00:00:00Z' }])]]
}, async w => {
  expect(await w.panel({ ...sintel, imdb: null }).done()).toContain('Halina Reijn')
  const n = w.log.length
  expect(await w.panel({ type: 'movie', title: 'Other" } #' }).done()).toContain('Nothing found for')
  expect(w.log.length).toBe(n + 1) // a name that could end the quoted text is never put in a query
}))

test('nothing found, and a search for another name', () => using({}, async w => {
  const p = w.panel({ type: 'movie', title: 'Nowhere Film', year: 2001 })
  expect(await p.done()).toContain('Nothing found for Nowhere Film (2001).')
  await p.press('find', null, { title: ' ' })
  expect(await p.text()).toContain('Enter a title or an IMDb id.')
  await p.press('find', null, { title: 'Sintel' })
  expect(await p.done()).toContain('tt1727587')
  await p.press('find', null, { title: 'Nobody' })
  expect(await p.done()).toContain('Nothing found for Nobody.')
}))

test('a person: their part here, elsewhere in the library, and known for', () => using({}, async w => {
  const p = w.panel(sintel)
  await p.done()
  await p.press('person', 'Q540456')
  const v = await p.done()
  expect(v).toContain('born 1975 · voice actor')
  expect(v).toContain('Halina Reijn (born 10 November 1975) is a Dutch filmmaker. She was an actress.')
  expect(v).not.toContain('A third sentence')
  expect(v).toMatch(/in your library.*Sintel.*as Sintel.*known for.*An Invented Film/)
  expect(count(v, '"title":"Sintel"')).toBe(1) // not under known for too
  expect(v).not.toContain('"route"') // a panel has no addresses
  await p.press('back')
  expect(await p.text()).toContain('"title":"Thom Hoffman"')
}))

test('picture credits name file, author and licence', () => using({}, async w => {
  const p = w.panel(sintel)
  await p.done()
  await p.press('credits')
  expect(await p.done()).toContain('Halina Reijn: Halina Reijn-66123 (cropped).jpg, Ada Photographer, CC BY-SA 4.0, commons.wikimedia.org')
}))

test('pictures turned off: none is asked for or shown', () => using({ settings: { ahead: false, pictures: false } }, async w => {
  const v = await w.panel(sintel).done()
  expect(v).not.toContain('"image"')
  expect(v).not.toContain('picture credits')
  expect(w.log.some(u => u.includes('commons'))).toBe(false)
}))

test('with the network stalled every screen still answers at once', () => using({ over: [[/./, () => new Promise(() => {})]] }, async w => {
  const p = w.panel(sintel)
  const t = Date.now()
  for (const e of [null, 'tab', 'person', 'fix', 'back', 'credits', 'retry']) { if (e) await p.press(e, 'x'); await p.view() }
  await w.tab().view()
  expect(Date.now() - t).toBeLessThan(1000)
}))

const down = re => [re, new Error('offline')]
test('no network and nothing kept: says so, and try again works', () => {
  let off = true
  const real = sites().answer
  return using({ over: [[/./, async u => off ? new Error('offline') : (await real(u)).body]] }, async w => {
    const p = w.panel(sintel)
    const v = await p.done()
    expect(v).toContain('Could not reach Wikidata. Check the connection.')
    expect(v).toContain('try again')
    off = false
    await p.press('retry')
    expect(await p.done()).toContain('Halina Reijn')
  })
})
test('a bridge that is starting again: tried once more unasked, and only a second failure is said, in its own words', async () => {
  const real = sites().answer
  let gone = 1
  const bridge = async req => {
    if (gone-- > 0) throw new TypeError('Failed to fetch')
    const a = await real(req.url)
    return new Response(a.body, { headers: { 'x-mote-status': String(a.status), 'x-mote-url': req.url } })
  }
  await using({ bridge }, async w => {
    const v = await w.panel(sintel).done()
    expect(v).toContain('Halina Reijn')
    expect(v).not.toMatch(/did not answer|did not pass|Could not reach/)
  })
  gone = Infinity
  await using({ bridge }, async w => {
    const v = await w.panel(sintel).done()
    expect(v).toContain("Mote's bridge did not pass the request on to Wikidata. It may be starting again.")
    expect(v).not.toContain('Check the connection')
    expect(w.log).toEqual([]) // and no site was asked without it
  })
})
test('a site that wants to know who asks (Wikidata) is told, through the bridge; a refusal is said as one', async () => {
  const real = sites().answer
  let named = /^Mote-CastAndFacts\/\d+\.\d+\.\d+ \(https:\/\/mote\.watch\)$/
  const bridge = async req => {
    const no = req.url.includes('/sparql') && !named.test(req.headers['user-agent'])
    const a = no ? { status: 403, body: '<html>Your user-agent does not conform' } : await real(req.url)
    return new Response(a.body, { headers: { 'x-mote-status': String(a.status), 'x-mote-url': req.url } })
  }
  await using({ bridge }, async w => {
    const v = await w.panel(sintel).done()
    expect(v).toContain('Halina Reijn')
    expect(v).not.toContain('refused')
  })
  named = /^nobody$/
  await using({ bridge }, async w => expect(await w.panel(sintel).done()).toContain('Wikidata refused the request.'))
})
test('one site down: what arrived is shown, with what is missing', async () => {
  await using({ over: [down(/^https:\/\/en\.wikipedia/)] }, async w => {
    const v = await w.panel(sintel).done()
    expect(v).toContain('Halina Reijn')
    expect(v).toContain('Wikipedia did not answer, so there is nothing to read yet.')
  })
  await using({ over: [down(/sparql/)] }, async w => {
    const v = await w.panel(pioneer).done()
    expect(v).toContain('James Rich')
    expect(v).toContain('Wikidata did not answer, so the crew and the facts are missing.')
  })
  await using({ over: [down(/shows\/4908/)] }, async w => {
    expect(await w.panel(pioneer).done()).toContain('TVmaze did not answer, so characters and pictures are missing.')
  })
  await using({ over: [down(/commons/)] }, async w => {
    const p = w.panel(sintel)
    expect(await p.done()).toContain('Wikimedia Commons did not answer, so some pictures are missing.')
  })
})
test('credits with no connection, a title with no cast, and one nobody knows anything about', async () => {
  let n = 0
  const real = sites().answer
  await using({ over: [[/commons/, async u => n++ ? new Error('offline') : (await real(u)).body]] }, async w => {
    const p = w.panel(sintel)
    await p.done()
    await p.press('credits')
    expect(await p.done()).toContain('Could not reach Wikimedia Commons. Check the connection.')
  })
  await using({ over: [[/sparql/, sparql([{ i: 'http://www.wikidata.org/entity/Q1', iLabel: 'Sintel', p: 'http://www.wikidata.org/prop/P577', v: '2010-01-01T00:00:00Z', vLabel: 'x' }])]] }, async w => {
    const p = w.panel(sintel)
    expect(await p.done()).toContain('Wikidata lists no cast for this title.')
    await p.press('tab', 'about')
    expect(await p.text()).toContain('Nothing more is known about this title.')
  })
})
test('a site that asks for a pause is left alone', () => using({ over: [[/sparql/, { status: 429, body: 'Too many requests. Please retry in 120 seconds.' }]] }, async w => {
  const p = w.panel(sintel)
  expect(await p.done()).toContain('Wikidata asked for a pause. Try again in a few minutes.')
  await p.press('retry')
  await p.done()
  expect(w.log.length).toBe(1)
}))
test('answers of the wrong shape are no answer, never a crash', async () => {
  for (const body of ['null', '[]', '{"results":{"bindings":[null,7,{"i":{"value":9}}]}}', '{"results":{"bindings":{}}}', 'not json', '{"metas":[null,{"id":{}}],"query":{"pages":[null]}}']) {
    await using({ over: [[/./, { status: 200, body }]] }, async w => {
      for (const m of [sintel, pioneer, { ...sintel, imdb: null }]) expect(typeof await w.panel(m).done()).toBe('string')
      expect(w.host.list()[0].state).toBe('running')
    })
  }
}, 30000) // 18 panels, each to its end: slow on a busy PC
