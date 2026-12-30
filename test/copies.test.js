import { describe, it, expect } from 'vitest'
import { groupCopies, copyOrder, qualityOf, copyWords, formatWords, startWords, songsWords, QUALITY_WORDS, COPY_LIMITS } from '../js/copies.js'

const SONGS = ['Tide Table', 'Lamp Oil', 'Low Field', 'Kite String']
let n = 0
const row = (who, path, name, over = {}) => ({
  file: `nf_${++n}`, from: `np_${who}`, folder: `nd_${who}_${path.join('_')}`, fromName: who, name, path, size: 1000 + n, ext: name.split('.').pop(),
  audio: { bitrate: null, vbr: null, duration: null, rate: null, depth: null }, free: true, speed: 100, queue: 0, checked: false, ...over
})
/** One person's folder of the first `count` songs. */
const folder = (who, { path = ['Ada Wren', 'Paper Lanterns'], count = 4, ext = 'flac', bitrate = null, ...over } = {}) =>
  SONGS.slice(0, count).map((s, i) => row(who, path, `0${i + 1} - ${s}.${ext}`, { audio: { bitrate }, ...over }))
const group = (items, opts) => groupCopies([{ net: 'one', items }], opts)
const pickOf = (items, opts) => group(items, opts).albums[0].pick.fromName

describe('the quality of a file', () => {
  it.each([
    ['flac', null, 'full'], ['wav', 100, 'full'], ['alac', null, 'full'], ['mp3', 320, 'high'], ['mp3', 256, 'high'], ['opus', 255, 'good'],
    ['mp3', 160, 'good'], ['mp3', 159, 'low'], ['mp3', null, 'unknown'], ['m4a', 0, 'unknown']
  ])('%s at %s is %s', (ext, bitrate, q) => expect(qualityOf(ext, bitrate)).toBe(q))
  it('has a word for each', () => expect(Object.values(QUALITY_WORDS)).toEqual(['full quality', 'high quality', 'good', 'low quality', 'not stated']))
  it('takes nothing from a name: a folder that says 320 or FLAC changes nothing', () => {
    const got = group(folder('aa', { path: ['Ada Wren', 'Paper Lanterns [FLAC 320]'], ext: 'mp3' }))
    expect(got.albums[0].pick.quality).toBe('unknown')
  })
  it('a copy is as good as its worst song', () => {
    const items = folder('aa', { ext: 'mp3', bitrate: 320 })
    items[2].audio = { bitrate: 128 }
    expect(group(items).albums[0].pick.quality).toBe('low')
  })
})

describe('which copy is picked', () => {
  const mp3 = bitrate => ({ ext: 'mp3', bitrate })
  it.each([
    ['all the songs before better sound', { count: 4, ...mp3(128) }, { count: 3 }, 'best'],
    ['the better sound before a free place', { free: false, queue: 30 }, mp3(320), 'best'],
    ['high is enough: a free place before full quality', mp3(320), { free: false, queue: 2 }, 'high'],
    ['high is enough: good is still less than full', { free: false, queue: 2 }, mp3(192), 'high'],
    ['not stated comes after low', mp3(96), { ext: 'mp3' }, 'best'],
    ['what can start now before any line', {}, { free: false, queue: 0 }, 'best'],
    ['the shorter line', { free: false, queue: 2, speed: 1 }, { free: false, queue: 9 }, 'best'],
    ['a line of a known length before an unknown one', { free: false, queue: 500 }, { free: false, queue: null }, 'best'],
    ['a line before nothing said', { free: false, queue: null }, { free: null, queue: null }, 'best'],
    ['between equals the checked one', { checked: true, speed: 1 }, { speed: 9999 }, 'best'],
    ['then the faster', { speed: 200 }, { speed: null }, 'best']
  ])('%s', (_, first, second, want) => {
    // the winner is named last, so the names alone would not choose it
    expect(pickOf([...folder('aa', second), ...folder('zz', first)], { want })).toBe('zz')
  })
  it('gives the same order for equals, and the words say why', () => {
    const items = [...folder('bb'), ...folder('aa')]
    const [album] = group(items).albums
    expect(album.copies.map(c => c.fromName)).toEqual(['aa', 'bb'])
    expect(copyWords(album.pick, album.of)).toEqual(['full quality', 'all 4 songs', 'can start now'])
    expect([...album.copies].reverse().sort(copyOrder())).toEqual(album.copies)
  })
  it('a network without lines starts at once', () => {
    const [album] = groupCopies([{ net: 'two', lines: false, items: folder('aa', { free: null, queue: null, checked: true, count: 3 }) }, { net: 'one', items: folder('bb') }]).albums
    expect(album.copies.map(c => c.net)).toEqual(['one', 'two'])
    expect(copyWords(album.copies[1], album.of)).toEqual(['full quality', '3 of 4 songs', 'starts at once', 'checked on arrival'])
  })
})

describe('words', () => {
  it.each([[0, 'next in line'], [1, '2nd in line'], [2, '3rd in line'], [10, '11th in line'], [11, '12th in line'], [20, '21st in line']])('%s waiting: %s', (queue, words) => {
    expect(startWords({ lines: true, free: false, queue })).toBe(words)
  })
  it('says nothing it was not told', () => {
    expect(startWords({ lines: true, free: null, queue: null })).toBe('')
    expect(songsWords(1, 1)).toBe('')
  })
  it.each([
    [{ ext: 'flac', audio: { rate: 44100, depth: 16 } }, 'FLAC, as on a CD'],
    [{ ext: 'flac', audio: { rate: 96000, depth: 24 } }, 'FLAC, finer than a CD'],
    [{ ext: 'flac', audio: {} }, 'FLAC'],
    [{ ext: 'mp3', audio: { bitrate: 320 } }, 'MP3, 320 kbit/s'],
    [{ ext: 'mp3', audio: {} }, 'MP3']
  ])('the format of %o', (over, words) => {
    const items = SONGS.map((s, i) => row('aa', ['Ada Wren', 'Paper Lanterns'], `0${i + 1} ${s}.${over.ext}`, over))
    expect(formatWords(group(items).albums[0].pick)).toBe(words)
  })
  it('names no format for mixed endings', () => {
    expect(formatWords(group([...folder('aa', { count: 1 }), row('aa', ['Ada Wren', 'Paper Lanterns'], '02 - Lamp Oil.mp3')]).albums[0].pick)).toBe('')
  })
})

describe('albums and songs', () => {
  it('knows one album from several people who name it their own way', () => {
    const got = group([
      ...folder('aa'),
      ...folder('bb', { path: ['Music', 'Ada Wren - 2019 - Paper Lanterns [FLAC]'] }),
      ...folder('cc', { path: ['stuff', 'Music', 'paper lanterns (2019)'] }),
      ...SONGS.map((s, i) => row('dd', ['@@xy', 'Ada_Wren-Paper_Lanterns-WEB-2019-GRP'], `0${i + 1}-ada_wren-${s.toLowerCase().replace(/ /g, '_')}.mp3`))
    ])
    expect(got.songs).toEqual([])
    expect(got.albums).toHaveLength(1)
    expect(got.albums[0]).toMatchObject({ artist: 'Ada Wren', title: 'Paper Lanterns', year: 2019, of: 4, people: 4 })
    expect(got.albums[0].copies.every(c => c.songs === 4)).toBe(true)
  })
  it('puts the discs of one folder together, in order', () => {
    const items = [row('aa', ['Ada Wren', 'Salt Roads', 'CD2'], '01 - Far.flac'), row('aa', ['Ada Wren', 'Salt Roads', 'CD1'], '01 - Near.flac')]
    const [album] = group(items).albums
    expect(album.pick.files.map(f => f.title)).toEqual(['Near', 'Far'])
    expect(album.pick.folders).toHaveLength(2)
  })
  it('keeps two formats of one person apart, and takes the better file where one folder has a song twice', () => {
    const two = group([...folder('aa', { path: ['Ada Wren', 'Paper Lanterns', 'FLAC'] }), ...folder('aa', { path: ['Ada Wren', 'Paper Lanterns', 'MP3'], ext: 'mp3', bitrate: 320 })])
    expect(two.albums[0]).toMatchObject({ people: 1 })
    expect(two.albums[0].copies.map(c => c.quality)).toEqual(['full', 'high'])
    const one = group([...folder('aa'), ...folder('aa', { ext: 'mp3', bitrate: 320 })])
    expect(one.albums[0].copies).toHaveLength(1)
    expect(one.albums[0].pick).toMatchObject({ songs: 4, quality: 'full' })
  })
  it('two songs of one title under two numbers are two songs', () => {
    const items = [row('aa', ['Ada Wren', 'Salt Roads'], '01 - Door.flac'), row('aa', ['Ada Wren', 'Salt Roads'], '09 - Door.flac')]
    expect(group(items).albums[0].of).toBe(2)
  })
  it('keeps a live recording apart', () => {
    const got = group([...folder('aa'), ...folder('bb', { path: ['Ada Wren', 'Paper Lanterns (Live)'] })])
    expect(got.albums.map(a => a.title).sort()).toEqual(['Paper Lanterns', 'Paper Lanterns (live)'])
  })
  it('counts a copy against the fullest one', () => {
    const [album] = group([...folder('aa', { count: 2 }), ...folder('bb')]).albums
    expect(album.copies.map(c => [c.fromName, songsWords(c.songs, album.of)])).toEqual([['bb', 'all 4 songs'], ['aa', '2 of 4 songs']])
  })
  it('a padded folder does not come first where three people or more have the album', () => {
    const extra = ['Extra One', 'Extra Two'].map(s => row('aa', ['Ada Wren', 'Paper Lanterns'], `${s}.flac`))
    const padded = [...folder('aa', { count: 3 }), ...extra]
    const [three] = group([...padded, ...folder('bb'), ...folder('cc')]).albums
    expect(three.of).toBe(4)
    expect(three.copies.map(c => [c.fromName, c.songs])).toEqual([['bb', 4], ['cc', 4], ['aa', 3]])
    const [two] = group([...padded, ...folder('bb')]).albums
    expect(two).toMatchObject({ of: 5 })
    expect(two.pick.fromName).toBe('aa')
  })
  it('counts the fullest copy where three people have nothing in common', () => {
    const of = (who, names) => names.map(x => row(who, ['Ada Wren', 'Salt Roads'], x + '.flac'))
    const [album] = group([...of('aa', ['A', 'B', 'C']), ...of('bb', ['D', 'E']), ...of('cc', ['F'])]).albums
    expect(album.of).toBe(3)
  })
  it('lists as songs what fits no album: no folder, a folder that says nothing, one song alone', () => {
    const got = group([
      row('aa', [], 'Ada Wren - Tide Table.mp3', { audio: { bitrate: 320, duration: 200 } }),
      row('bb', ['Music', 'Downloads'], 'Ada Wren - Tide Table.flac', { audio: { duration: 202 } }),
      row('cc', ['Ada Wren', 'Paper Lanterns'], '01 - Tide Table.mp3'),
      row('dd', ['Music'], 'Lamp Oil.mp3')
    ])
    expect(got.albums).toEqual([])
    expect(got.songs.map(s => [s.artist, s.title, s.people])).toEqual([['Ada Wren', 'Tide Table', 3], ['', 'Lamp Oil', 1]])
    expect(got.songs[0]).toMatchObject({ album: 'Paper Lanterns', duration: 202 })
    expect(got.songs[0].pick.fromName).toBe('bb')
  })
  it('does not guess the artist of a name two artists have', () => {
    const got = group([...folder('aa'), ...folder('bb', { path: ['Cobb Lane', 'Paper Lanterns'] }), ...folder('cc', { path: ['Paper Lanterns'] })])
    expect(got.albums.map(a => a.artist).sort()).toEqual(['', 'Ada Wren', 'Cobb Lane'])
  })
  it('several networks in one answer: the same name on two is two people', () => {
    const [album] = groupCopies([{ net: 'one', items: folder('aa') }, { net: 'two', items: folder('aa') }]).albums
    expect(album.people).toBe(2)
    expect(album.copies.map(c => c.net)).toEqual(['one', 'two'])
  })
})

describe('folders and names that could mislead', () => {
  const files = (path, names, who = 'aa') => names.map(x => row(who, path, x))
  it('knows disc folders under format folders', () => {
    const got = group([...files(['Ada Wren', 'Salt Roads', 'CD1', 'FLAC'], ['01 - Near.flac']), ...files(['Ada Wren', 'Salt Roads', 'CD2', 'FLAC'], ['01 - Far.flac'])])
    expect(got.albums[0]).toMatchObject({ artist: 'Ada Wren', title: 'Salt Roads', of: 2 })
  })
  it('finds the artist above a folder of albums', () => {
    const got = group([...folder('aa', { path: ['Ada Wren', 'Albums', 'Paper Lanterns'] }), ...folder('bb', { path: ['Cobb Lane', 'Albums', 'Paper Lanterns'] })])
    expect(got.albums.map(a => a.artist)).toEqual(['Ada Wren', 'Cobb Lane'])
  })
  it('reads a release folder with the help of the file name', () => {
    const got = group(files(['Abc-123-Salt_Roads-WEB-2019-GRP'], ['01-abc-123-near.flac', '02-abc-123-far.flac']))
    expect(got.albums[0]).toMatchObject({ artist: 'Abc-123', title: 'Salt Roads' })
    expect(got.albums[0].pick.files.map(f => f.title)).toEqual(['near', 'far'])
  })
  it('takes an artist with a dash in the name off the title', () => {
    const got = group(files(['Abc-123', 'Salt Roads'], ['01-abc-123-near.flac', '02-abc-123-far.flac']))
    expect(got.albums[0].pick.files.map(f => f.title)).toEqual(['near', 'far'])
  })
  it('keeps a live recording apart when the name has the word too', () => {
    const got = group([...folder('aa', { path: ['Ada Wren', 'Live Wire'] }), ...folder('bb', { path: ['Ada Wren', 'Live Wire (Live)'] })])
    expect(got.albums.map(a => a.title).sort()).toEqual(['Live Wire', 'Live Wire (live)'])
  })
  it('two names that are shown alike are two people', () => {
    const [album] = group([...folder('a  b', { count: 2, from: 'np_1' }), ...folder('a b', { count: 2, from: 'np_2' })]).albums
    expect(album.people).toBe(2)
    expect(album.copies).toHaveLength(2)
  })
  it('the same title on two discs is two songs, also without numbers', () => {
    const items = [...files(['Ada Wren', 'Salt Roads', 'CD1'], ['Door.flac']), ...files(['Ada Wren', 'Salt Roads', 'CD2'], ['Door.flac', 'Other.flac'])]
    expect(group(items).albums[0].of).toBe(3)
  })
  it('does not call a low sample rate finer than a CD', () => {
    const got = group(folder('aa').map(r => ({ ...r, audio: { rate: 22050, depth: 24 } })))
    expect(formatWords(got.albums[0].pick)).toBe('FLAC')
  })
  it('rows that differ only in what they say of the person keep one order', () => {
    const [one] = folder('aa', { count: 1 })
    const items = [{ ...one, speed: 1 }, { ...one, speed: 9 }]
    expect(group([...items].reverse())).toEqual(group(items))
  })
})

describe('what strangers send', () => {
  it('takes nothing that is no song, and nothing broken', () => {
    const good = row('aa', ['x'], 'a.mp3')
    const bad = [null, 3, [], {}, { ...good, file: '' }, { ...good, size: -1 }, { ...good, size: 1.5 }, { ...good, name: '' }, { ...good, name: 7 }, { ...good, name: '\u202e\u0000', ext: 'mp3' },
      { ...good, fromName: '', from: null }, row('aa', ['x'], 'cover.jpg'), row('aa', ['x'], 'film.mkv')]
    expect(group(bad)).toMatchObject({ albums: [], songs: [], other: bad.length })
    expect(groupCopies(null)).toEqual({ albums: [], songs: [], cut: 0, other: 0 })
    expect(groupCopies([null, { net: 'one' }])).toMatchObject({ songs: [] })
    expect(group([{ ...good, ext: 'NOPE!', path: 'no list', audio: 'x', free: 'yes', queue: -1, speed: NaN }]).songs[0].pick).toMatchObject({ free: null, queue: null, speed: null })
  })
  it('takes control and direction characters out and cuts long names', () => {
    const long = 'é'.repeat(100000)
    const got = group([row('a\u202ea\u0007', ['Ada\u200b Wren', long], `01 - ${long}.mp3`), row('a\u202ea\u0007', ['Ada\u200b Wren', long], '02 - שיר\u2067.mp3')])
    // a copy's key is never shown: it keeps the name as it came, so that two that look alike stay two
    // eslint-disable-next-line no-control-regex
    expect(JSON.stringify(got, (k, v) => k === 'key' ? undefined : v)).not.toMatch(/[\u202e\u2067\u200b\u0007]|\\u0007/)
    for (const s of [...got.albums, ...got.songs]) for (const f of s.pick.files) expect([...f.name].length).toBeLessThanOrEqual(COPY_LIMITS.name)
  })
  it('is the same for the same rows in another order, bounded and quick for many', () => {
    const items = []
    for (let p = 0; items.length < COPY_LIMITS.rows + 500; p++) items.push(...folder(`p${p}`, { path: ['Ada Wren', `Record ${p % 40}`], count: 1 + p % 4, speed: p % 7 }))
    const t = performance.now()
    const first = group(items)
    expect(performance.now() - t).toBeLessThan(5000)
    let x = 7
    const mixed = items.map(r => [(x = (x * 48271) % 2147483647), r]).sort((a, b) => a[0] - b[0]).map(a => a[1])
    expect(group(mixed)).toEqual(first)
    expect(first.cut).toBe(items.length - COPY_LIMITS.rows)
    expect(first.albums.length + first.songs.length).toBeLessThanOrEqual(COPY_LIMITS.rows)
  })
  it('holds no more songs in one copy than can be fetched at once', () => {
    const items = Array.from({ length: 300 }, (_, i) => row('aa', ['Ada Wren', 'Long'], `Song number ${i}.mp3`))
    expect(group(items).albums[0].pick.songs).toBe(COPY_LIMITS.files)
  })
  it.each(['('.repeat(255), '['.repeat(120) + 'live', ' - '.repeat(85), '1-'.repeat(127), '.'.repeat(255)])('is quick with a name made to be slow: %#', s => {
    const t = performance.now()
    group(Array.from({ length: 2000 }, (_, i) => row(`p${i}`, [s, s], `${s}.mp3`)))
    expect(performance.now() - t).toBeLessThan(5000)
  })
})
