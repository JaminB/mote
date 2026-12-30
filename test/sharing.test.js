import { describe, it, expect } from 'vitest'
import { build } from '../js/catalog.js'
import { SHARING_TEXT as T, namesOf, nameCalls, shareList, whyLine, pressOf, thingsOf, callsFor, sharers, headOf, placesOf, shareError, tookOf, backTries, vouchOf, vouchCalls } from '../js/sharing.js'
import { NETSET_TEXT, netsOf, readNets } from '../js/netsettings.js'
import { entry } from './fixtures.js'
import { EXAMPLE, SHELF } from './network-facts.js'
import { createNetworkBridge } from './network-bridge.js'

const A = 'a'.repeat(40); const B = 'b'.repeat(40); const C = 'c'.repeat(40); const D = 'd'.repeat(40)
const one = entry(['Example Artist/First Example (2001)/01 - Opening.flac', 'Example Artist/First Example (2001)/02 - Closing.flac', 'Example Artist/First Example (2001)/cover.jpg'], { h: A, n: 'some-release-name' })
const two = entry(['Example Artist/Second Example (2004)/01 - Again.mp3', 'Other Artist/Third Example (2009)/01 - Else.mp3'], { h: B, n: 'two-in-one' })
const book = entry(['Example Writer - Example Book/Example Book - Chapter 01.mp3', 'Example Writer - Example Book/Example Book - Chapter 02.mp3', 'Example Writer - Example Book/Example Book - Chapter 03.mp3'], { h: C, n: 'Example Writer - Example Book (audiobook)' })
const cat = build([one, two, book])
const row = (h, i, state = 'shared', as = null) => ({ h, i, as, length: 10, state })
const net = (more = {}, facts = EXAMPLE, id = 'example', name = 'Example') => ({ id, name, said: false, only: false, facts, now: { on: true, state: 'ready', shares: true, share: { on: true, why: null, songs: 1 }, account: { kind: 'kept', user: 'x' }, ...more } })

describe('the names the bridge is told', () => {
  const names = namesOf(cat)
  it('an album with its artist and year, its songs with their numbers, nothing that is not sound', () => {
    expect(names.get(A)).toEqual({ kind: 'music', artist: 'Example Artist', album: 'First Example', year: 2001, files: { 0: '01 Opening', 1: '02 Closing' } })
  })
  it('several albums in one torrent: each song says its own, and what is true of all is said once', () => {
    expect(names.get(B)).toEqual({ kind: 'music', artist: null, album: null, year: null, files: { 0: { title: '01 Again', artist: 'Example Artist', album: 'Second Example', year: 2004 }, 1: { title: '01 Else', artist: 'Other Artist', album: 'Third Example', year: 2009 } } })
    const all = namesOf(build([entry(['Example Artist/One Example (2001)/01 - A.mp3', 'Example Artist/Two Example (2002)/01 - B.mp3'], { h: A })])).get(A)
    expect(all).toEqual({ kind: 'music', artist: 'Example Artist', album: null, year: null, files: { 0: { title: '01 A', album: 'One Example', year: 2001 }, 1: { title: '01 B', album: 'Two Example', year: 2002 } } })
  })
  it('an audiobook is said to be no music, a film is not spoken of', () => {
    expect(names.get(C)).toEqual({ kind: null })
    expect(namesOf(build([entry(['Example.Film.2001.1080p.mkv'], { h: A })])).size).toBe(0)
  })
  it('never the torrent\'s own name, a path or a file\'s name; an unknown artist is none', () => {
    const v = namesOf(build([entry(['Loose Example/01 - Song.mp3', 'Loose Example/02 - Song Two.mp3'], { h: A, n: 'Loose Example' })])).get(A)
    expect(v.album).toBe(null)
    const text = JSON.stringify([...names]); for (const no of ['some-release-name', 'two-in-one', '.flac', '.mp3', 'Example Artist/']) expect(text).not.toContain(no)
    expect(namesOf(build([entry(['01 - Song.mp3', '02 - Song Two.mp3'], { h: A, n: 'x' })])).get(A).artist).toBe(null)
  })
  it('a sign in a name stays: the bridge makes it fit', () => {
    const e = entry(['Album/01 - Song.mp3'], { h: A, x: { 0: { artist: 'Ex/Ample', albumArtist: 'Ex/Ample', album: 'What: Example', title: 'One/Two', track: 1 } } })
    expect(namesOf(build([e])).get(A)).toMatchObject({ artist: 'Ex/Ample', files: { 0: '01 One/Two' } })
  })
  it('the number of the disc where there are two, who sings on a compilation', () => {
    const discs = namesOf(build([entry(['Example Artist/Long Example/CD1/01 - A.mp3', 'Example Artist/Long Example/CD2/01 - B.mp3'], { h: A })])).get(A)
    expect(Object.values(discs.files)).toEqual(['1-01 A', '2-01 B'])
    const x = n => ({ artist: 'Singer ' + n, albumArtist: 'Various Artists', album: 'Many Examples', title: 'Song ' + n, track: n, comp: true })
    const comp = namesOf(build([entry(['Many/01.mp3', 'Many/02.mp3', 'Many/03.mp3'], { h: A, x: { 0: x(1), 1: x(2), 2: x(3) } })])).get(A)
    expect(comp).toMatchObject({ artist: 'Various Artists', files: { 0: { title: '01 Song 1', artist: 'Singer 1' }, 2: { title: '03 Song 3', artist: 'Singer 3' } } })
  })
  it('an artist or album that only the torrent\'s name says is not for others, and leaving out still knows the artist', () => {
    const of = (files, n, more) => namesOf(build([entry(files, { h: A, n, ...more })])).get(A)
    const files = ['Some.Group.Release-GRP/Album One/01 - A.mp3', 'Some.Group.Release-GRP/Album Two/01 - B.mp3']
    expect(of(files, 'Some.Group.Release-GRP')).toMatchObject({ artist: 'Some Group Release-GRP', artistShown: false, album: null, files: { 0: { title: '01 A', album: 'Album One' }, 1: { title: '01 B', album: 'Album Two' } } })
    const named = ['Example Artist - First Example (2001)/01 - Opening.mp3', 'Example Artist - First Example (2001)/02 - Closing.mp3']; const n = 'Example Artist - First Example (2001)'
    expect(of(named, n)).toEqual({ kind: 'music', artist: 'Example Artist', artistShown: false, album: null, year: null, files: { 0: '01 Opening', 1: '02 Closing' } })
    // a tag says it too: then it is not the torrent's word
    const x = { artist: 'Example Artist', album: 'First Example' }
    expect(of(named, n, { x: { 0: x, 1: x } })).toEqual({ kind: 'music', artist: 'Example Artist', album: 'First Example', year: 2001, files: { 0: '01 Opening', 1: '02 Closing' } })
    // also of one album of two: whoever is named there is no secret of the torrent's name
    const two = of(['Example Artist/One (2001)/01 - A.mp3', 'Example Artist/Two (2002)/01 - B.mp3'], 'Example Artist', { x: { 0: { artist: 'Example Artist', album: 'One' } } })
    expect(two.artist).toBe('Example Artist'); expect(two).not.toHaveProperty('artistShown')
    // so do the owner's own words
    const e = entry(named, { h: A, n }); e.ov = { 0: { artist: 'Example Artist', album: 'First Example' } }
    expect(namesOf(build([e])).get(A)).toMatchObject({ artist: 'Example Artist', album: 'First Example' }); expect(namesOf(build([e])).get(A)).not.toHaveProperty('artistShown')
    // of one of two artists: said beside its songs
    const both = of(['Example Artist/One (2001)/01 - A.mp3', 'Other Artist/Two (2002)/01 - B.mp3'], 'Example Artist')
    expect(both).toMatchObject({ artist: null, files: { 0: { artist: 'Example Artist', artistShown: false }, 1: { artist: 'Other Artist' } } }); expect(both.files[1]).not.toHaveProperty('artistShown')
    expect(of(['Loose/01 - Song.mp3', 'Loose/02 - Song Two.mp3'], '').artist).toBe(null)
  })
  it('is sent once, in calls that the bridge takes, and then only what changed', () => {
    const sent = new Map(); const calls = nameCalls(names, sent)
    expect(calls).toHaveLength(1); expect(Object.keys(calls[0].body)).toEqual([A, B, C])
    for (const [h, t] of calls[0].told) sent.set(h, t)
    expect(nameCalls(names, sent)).toEqual([])
    sent.set(A, 'old'); expect(Object.keys(nameCalls(names, sent)[0].body)).toEqual([A])
    const lots = new Map(Array.from({ length: 900 }, (_, i) => [String(i).padStart(40, '0'), { kind: 'music', artist: 'é'.repeat(300), album: null, year: null, files: {} }]))
    const many = nameCalls(lots, new Map()); expect(many.length).toBeGreaterThan(1)
    for (const c of many) expect(new TextEncoder().encode(JSON.stringify(c.body)).length).toBeLessThan(256 * 1024)
    expect(many.flatMap(c => c.told)).toHaveLength(900)
  })
})

describe('the list', () => {
  const rows = [row(A, 0, 'shared', 'Music\\Example Artist\\First Example (2001)\\01 Opening.flac'), row(A, 1, 'part'), row(B, 0, 'left'), row(B, 1, 'private'), row(C, 0, 'other'), row('d'.repeat(40), 0, 'other'), row('e'.repeat(40), 0, 'shared', 'Music\\Gone Artist\\Gone Example\\01 Away.mp3')]
  const l = shareList(cat, rows)
  it('by artist and album, with the reason beside each, and no books', () => {
    expect(l.artists.map(a => [a.name, a.albums.map(b => [b.title, b.line])])).toEqual([
      ['Example Artist', [['First Example', '1 of 2 songs: 1 not whole yet.'], ['Second Example', 'Not shared: you left it out.']]],
      ['Gone Artist', [['Gone Example', '1 song']]],
      ['Other Artist', [['Third Example', 'Never shared: from a private torrent.']]]
    ])
    expect(l).toMatchObject({ albums: 2, songs: 2, bytes: 20 }); expect(l.list).toHaveLength(2)
    expect(l.artists[0].albums[0]).toMatchObject({ id: expect.any(String), artistId: expect.any(String) }); expect(l.artists[1].albums[0].id).toBe(null)
  })
  it('what the library does not know stands under the artist the bridge was told, also when others do not read it', () => {
    const r = { ...row('e'.repeat(40), 0, 'shared', 'Music\\Unknown Artist\\Gone Example\\Track 1.mp3'), artist: 'Gone Artist' }
    expect(shareList(cat, [r]).artists.map(a => a.name)).toEqual(['Gone Artist'])
  })
  it('every reason of the bridge has words, and one that is new does not show itself', () => {
    for (const s of ['private', 'tracker', 'untold', 'other', 'part', 'asked', 'left', 'unsure', 'toString']) {
      expect(whyLine([{ state: s }])).toMatch(/^(Not|Never) shared.*\.$/); expect(whyLine([{ state: s }, { state: 'shared' }])).toMatch(/^1 of 2 songs: 1 .*\.$/)
      expect(whyLine([{ state: s }])).not.toMatch(/toString|untold/)
    }
    expect(whyLine([{ state: 'left' }, { state: 'part' }])).toBe('0 of 2 songs: 1 left out, 1 not whole yet.')
  })
  it('what can be pressed: only the own computer shares again', () => {
    const p = (states, own) => pressOf({ songs: states.map(state => ({ state })), shared: states.filter(s => s === 'shared').length, left: states.filter(s => s === 'left').length }, own)
    expect(p(['shared', 'left'], true)).toBe('leave'); expect(p(['left'], true)).toBe('again'); expect(p(['left'], false)).toBe(null); expect(p(['shared'], false)).toBe('leave')
    expect(p(['private'], true)).toBe(null); expect(p(['part'], true)).toBe('leave'); expect(p(['left', 'part'], true)).toBe('again')
  })
  it('a whole torrent goes as one, a part of it file by file', () => {
    expect(thingsOf(l.artists[0].albums[0].songs, rows)).toEqual([[A]]); expect(thingsOf([{ h: B, i: 0 }], rows)).toEqual([[B, 0]])
  })
  it('an artist by name, what has none by its songs', () => {
    const songs = [{ h: A, i: 0 }, { h: A, i: 1 }]
    expect(callsFor({ songs, artists: ['Example Artist'] }, false, rows, { names: namesOf(cat) })).toEqual([{ artist: 'Example Artist', share: false }])
    expect(callsFor({ songs, artists: ['Example Artist'] }, true, rows)).toEqual([{ artist: 'Example Artist', share: true }, { at: [A], share: true }])
    expect(callsFor({ songs, artists: ['Unknown artist'] }, false, rows)).toEqual([{ at: [A], share: false }])
  })
  it('leaving out an artist leaves out every song shown under it, also one that the bridge does not know by that name', async () => {
    const c = build([one, two, entry(['Example Artist/Best Example (2005)/01 - Best.mp3'], { h: D, n: 'Example Artist' })]); const names = namesOf(c); expect(names.get(D).artist).toBe('Example Artist')
    const b = createNetworkBridge(); await b.networks.names(Object.fromEntries(names)); b.names[D] = { ...b.names[D], artist: null } // whoever told it
    b.shared = [row(A, 0), row(A, 1, 'untold'), row(D, 0)]; names.set(D, b.names[D])
    const [a] = shareList(c, b.shared).artists; const songs = a.albums.flatMap(x => x.songs); expect(songs).toHaveLength(3)
    const was = b.shared.map(r => ({ ...r })); const done = []
    for (const call of callsFor({ songs, artists: a.names }, false, was, { names })) done.push({ call, answer: await (call.artist ? b.networks.leaveArtist(call.artist, call.share) : b.networks.leave(call.at, call.share)) })
    expect(b.shared.map(r => r.state)).toEqual(['left', 'left', 'left']); expect(tookOf(done, was)).toBe(3); expect(T.artistOut(3, a.name)).toBe('3 songs left out. Later music by Example Artist stays out too.')
    // a song in nobody's names goes by itself
    expect(callsFor({ songs: [{ h: A, i: 0 }], artists: ['Example Artist'] }, false, [row(A, 0)])).toEqual([{ artist: 'Example Artist', share: false }, { at: [A], share: false }])
    for (const answer of [null, {}, { took: -1 }, { took: '4' }]) expect(tookOf([{ call: { artist: 'x', share: false }, answer }], [])).toBe(0)
  })
  it('each song of a torrent with several artists goes under its own', () => {
    expect(callsFor({ songs: [{ h: B, i: 0 }], artists: ['Example Artist'] }, false, [row(B, 0), row(B, 1)], { names: namesOf(cat) })).toEqual([{ artist: 'Example Artist', share: false }])
  })
  it('one album of an artist who is left out: the others stay out', async () => {
    const b = createNetworkBridge(); b.names = { [A]: { artist: 'Example Artist' }, [B]: { artist: 'Example Artist' } }
    b.shared = [row(A, 0), row(A, 1), row(B, 0)]; await b.networks.leaveArtist('Example Artist', false)
    expect(b.shared.map(r => r.state)).toEqual(['left', 'left', 'left'])
    await expect(b.networks.leave([A], true)).rejects.toMatchObject({ message: 'artist-left' })
    const all = b.shared.map(({ h, i }) => ({ h, i }))
    for (const c of backTries({ songs: all.slice(0, 2), all, by: ['Example Artist'] }, b.shared)[0]) await (c.artist ? b.networks.leaveArtist(c.artist, c.share) : b.networks.leave(c.at, c.share))
    expect(b.shared.map(r => r.state)).toEqual(['shared', 'shared', 'left'])
  })
  const press = async (b, calls) => { for (const c of calls) await (c.artist ? b.networks.leaveArtist(c.artist, c.share) : b.networks.leave(c.at, c.share)) }
  it('leaving out a singer takes their songs on compilations along, and one of these can come back alone', async () => {
    const x = n => ({ artist: 'Singer ' + n, albumArtist: 'Various Artists', album: 'Many Examples', title: 'Song ' + n, track: n, comp: true })
    const c = build([entry(['Singer 1/Own Example (2001)/01 - A.mp3'], { h: A }), entry(['Many/01.mp3', 'Many/02.mp3'], { h: B, x: { 0: x(1), 1: x(2) } })]); const names = namesOf(c)
    const b = createNetworkBridge(); await b.networks.names(Object.fromEntries(names)); b.names[D] = { artist: 'Singer 1', files: {} }; const lost = { ...row(D, 0), artist: 'Singer 1' } // of a torrent that this library does not know
    b.shared = [row(A, 0), row(B, 0), row(B, 1), lost]
    const states = () => b.shared.map(r => r.state); const heads = () => shareList(c, b.shared).artists; const songs = a => a.albums.flatMap(y => y.songs)
    const one = heads().find(a => a.name === 'Singer 1')
    const calls = callsFor({ songs: songs(one), artists: one.names }, false, b.shared, { names }); expect(calls).toEqual([{ artist: 'Singer 1', share: false }])
    await press(b, calls); expect(states()).toEqual(['left', 'left', 'shared', 'left'])
    // the song on the compilation: it is listed under Various Artists, who is not left out
    const va = heads().find(a => a.name === 'Various Artists'); const what = { songs: [songs(va)[0]], by: va.names, all: songs(va) }
    await expect(press(b, callsFor(what, true, b.shared, { names }))).rejects.toMatchObject({ message: 'artist-left' })
    const [back] = backTries(what, b.shared, names); expect(back).toEqual([{ at: [A], share: false }, { at: [D], share: false }, { artist: 'Singer 1', share: true }, { at: [B, 0], share: true }])
    await press(b, back); expect(states()).toEqual(['left', 'shared', 'shared', 'left']); expect(T.artistBack(['One', 'Two'])).toMatch(/One.* and .*Two.* is shared again/)
    await press(b, callsFor({ songs: songs(va), artists: va.names }, false, b.shared, { names })); expect(states()).toEqual(['left', 'left', 'left', 'left'])
  })
  it('an artist whose other songs are not whole yet is taken for left out only when the bridge says so again', () => {
    const names = new Map([[A, { artist: 'Various Artists', files: { 0: { artist: 'Singer 1' }, 1: { artist: 'Singer 2' } } }]])
    const what = { songs: [{ h: A, i: 0 }], by: ['Various Artists'], all: [{ h: A, i: 0 }, { h: A, i: 1 }] }
    for (const state of ['part', 'asked']) {
      const tries = backTries(what, [row(A, 0, 'left'), row(A, 1, state)], names)
      expect(tries).toEqual([[{ artist: 'Singer 1', share: true }, { at: [A, 0], share: true }], [{ at: [A, 1], share: false }, { artist: 'Singer 1', share: true }, { artist: 'Various Artists', share: true }, { at: [A, 0], share: true }]])
    }
  })
  it('one call for each way an artist is written', async () => {
    const c = build([entry(['Exämple/One (2001)/01 - A.mp3'], { h: A }), entry(['Example/Two (2002)/01 - B.mp3'], { h: B })]); const names = namesOf(c)
    const b = createNetworkBridge(); await b.networks.names(Object.fromEntries(names)); b.shared = [row(A, 0), row(B, 0)]
    const list = shareList(c, b.shared).artists; expect(list).toHaveLength(1); const what = { songs: list[0].albums.flatMap(y => y.songs), artists: list[0].names }
    for (const share of [false, true]) {
      const calls = callsFor(what, share, b.shared, { names }); expect(calls.filter(y => y.artist).map(y => y.artist).sort()).toEqual(['Example', 'Exämple'])
      await press(b, calls); expect(b.shared.map(r => r.state)).toEqual(share ? ['shared', 'shared'] : ['left', 'left'])
    }
    // the bridge did not take the names: each song goes by itself too
    expect(callsFor(what, false, b.shared, { names, sure: false }).filter(y => y.at)).toHaveLength(2)
  })
})

describe('how it stands', () => {
  const list = { albums: 212, songs: 2431, bytes: 61e9 }
  const head = (nets, at = { own: true }, l = list) => headOf(nets, l, at)
  it('sharing, with counts and where', () => {
    expect(head([net()])).toMatchObject({ is: 'sharing', act: { id: 'unshare', ids: ['example'] } }); expect(head([net()]).text).toMatch(/^212 albums, 2,431 songs, .* with anyone signed in to Example\.$/)
    const both = [net(), net({}, EXAMPLE, 'other', 'Other')]; expect(head(both).text).toMatch(/Example and Other/); expect(head(both).act.ids).toEqual(['example', 'other'])
    expect(head([net()], {}, { songs: 0, artists: [] }).text).toBe(T.empty); expect(head([net()], {}, { songs: 0, artists: [{}] }).text).toBe(T.noneOfIt)
  })
  it('and each way it does not', () => {
    expect(head([]).is).toBe('none'); expect(head([net({ shares: false }, SHELF)]).is).toBe('none'); expect(head([net()], { alive: false }).is).toBe('silent')
    expect(head([net({ shares: false })])).toMatchObject({ is: 'off', act: { id: 'share' } }); expect(head([net({ shares: false })], {}).act).toBe(null)
    expect(head([net({ state: 'stopped' })])).toMatchObject({ is: 'stopped', act: { id: 'unshare' } })
    expect(head([net({ on: false, state: 'signed-out', shares: false, account: null })])).toMatchObject({ is: 'out', act: null })
    expect(head([net({ state: 'connecting' })]).is).toBe('waits'); expect(head([net({ state: 'refused' })]).text).toMatch(/did not take/)
    const lost = net({ share: { why: 'left-unreadable' } }); expect(head([lost])).toMatchObject({ is: 'stopped', text: NETSET_TEXT.leftLost, act: { id: 'looked', ids: ['example'] } }); expect(head([lost], {}).act.id).toBe('unshare')
    expect(head([net({ share: { why: 'left-unread' } })]).text).toBe(NETSET_TEXT.leftUnread)
  })
  it('a switch per network only where there are two', () => {
    expect(placesOf([net()], true)).toMatchObject([{ name: 'Example', act: null }])
    const two = [net(), net({ shares: false }, EXAMPLE, 'other', 'Other'), net({ shares: false }, SHELF, 'shelf')]
    expect(placesOf(two, true).map(p => p.act?.id)).toEqual(['unshare', 'share']); expect(placesOf(two, false).map(p => p.act?.id)).toEqual(['unshare', undefined])
    expect(sharers([{ ...net(), now: null }])).toEqual([])
  })
  it('a network that shares counts also when no plugin of this browser names it', async () => {
    const b = createNetworkBridge(); b.accounts.set('example', { kind: 'kept', user: 'x', share: true }); b.turn('example', 'ready')
    for (const drivers of [[EXAMPLE, SHELF], []]) {
      const at = () => netsOf([], { drivers, states: readNets(b.net()) })
      expect(sharers(at())).toMatchObject([{ id: 'example', plugins: [] }]); expect(sharers(at())).toHaveLength(1)
      const says = headOf(at(), { albums: 1, songs: 2, bytes: 20, artists: [{}] }, { own: true })
      expect(says.is).not.toBe('none'); expect(says.act).toEqual({ id: 'unshare', label: T.stop, ids: ['example'] }); expect(placesOf(at(), true)).toMatchObject([{ id: 'example', text: T.sees }])
      await b.networks.share('example', false); expect(sharers(at())).toHaveLength(drivers.length ? 1 : 0); if (!drivers.length) expect(headOf(at(), null).text).toBe(T.none); await b.networks.share('example', true)
    }
  })
  it('what nobody can tell of is shared on a press, and only what was shown', async () => {
    const b = createNetworkBridge(); b.shared = [row(A, 0, 'untold'), row(A, 1, 'untold'), row(B, 0)]
    const v = vouchOf(await b.networks.sum('example'), true); expect(v.text).toBe('1 album, 2 songs from before: share them too?')
    b.shared.push(row(C, 0, 'untold')); await expect(b.networks.vouch({ all: v.all })).rejects.toMatchObject({ message: 'changed' }); expect(shareError({ message: 'changed' })).toBe(T.changed)
    await b.networks.vouch({ all: vouchOf(await b.networks.sum('example'), true).all }); expect(b.shared.every(r => r.state === 'shared')).toBe(true)
    expect(vouchOf(await b.networks.sum('example'), true)).toBe(null); expect(vouchOf({ untold: { albums: 1, songs: 2, all: 'x' } }, false)).toBe(null)
    for (const s of [null, {}, { untold: { songs: 1, albums: 1 } }, { untold: { songs: '9', albums: 1, all: 'x' } }]) expect(vouchOf(s, true)).toBe(null)
  })
  it('one album of a torrent with several: only that one goes along', async () => {
    const b = createNetworkBridge(); b.shared = [row(A, 0, 'untold'), row(B, 0, 'untold'), row(B, 1, 'untold')]
    expect(vouchCalls([b.shared[0], row(A, 1), row(A, 2, 'part')])).toEqual([{ h: A, files: [0] }]); expect(vouchCalls([row(A, 0)])).toEqual([])
    const [what] = vouchCalls([b.shared[1]]); expect(what).toEqual({ h: B, files: [0] })
    await b.networks.vouch(what); expect(b.shared.map(r => r.state)).toEqual(['untold', 'shared', 'untold']) // the rest of the torrent stays as it was
    await expect(b.networks.vouch({ h: B, files: [0, 1] })).rejects.toMatchObject({ message: 'changed' }); expect(b.shared[2].state).toBe('untold')
    for (const w of ['private', 'tracker', 'asked', 'artist-left']) expect(shareError({ message: w })).not.toMatch(/Try again/)
  })
  it('what the bridge would not do', () => {
    expect(shareError({ message: 'left-full' })).toMatch(/full/); expect(shareError({ message: 'not-this-computer' })).toBe(T.elsewhere)
    for (const e of [null, { message: 'constructor' }, { message: 'x' }]) expect(shareError(e)).toBe('The bridge did not do it. Try again.')
  })
  it('names no network, and none of the words that others use', () => {
    const all = JSON.stringify(Object.values(T).filter(x => typeof x !== 'function')); expect(all).not.toMatch(/upload|seed|peer|anonymous|secure/i)
  })
})
