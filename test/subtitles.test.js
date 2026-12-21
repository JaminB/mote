import { describe, it, expect } from 'vitest'
import { parseSubtitles, toVtt, langTag, createTracks, SUB_LIMITS, FILE_SUB_LIMITS } from '../js/subtitles.js'

const srt = (...texts) => texts.map((t, n) => `${n + 1}\n00:00:0${n},000 --> 00:00:0${n + 1},000\n${t}\n`).join('\n')
const textOf = raw => parseSubtitles(srt(raw)).cues[0]?.text

describe('subtitles: reading', () => {
  it('reads SRT: byte order mark, Windows line ends, comma and dot times', () => {
    const { cues, dropped } = parseSubtitles('\ufeff1\r\n00:00:01,500 --> 00:00:02,750\r\nOne\r\nline two\r\n\r\n2\r\n01:00:00.5 --> 01:00:01.250\r\nTwo\r\n')
    expect(cues).toEqual([{ start: 1.5, end: 2.75, text: 'One\nline two' }, { start: 3600.5, end: 3601.25, text: 'Two' }])
    expect(dropped).toBe(0)
  })
  it('reads SRT with no blank line between cues, and keeps a number that is speech', () => {
    expect(parseSubtitles('1\n00:00:01,000 --> 00:00:02,000\nOne\n2\n00:00:03,000 --> 00:00:04,000\n42').cues.map(c => c.text)).toEqual(['One', '42'])
  })
  it('reads WebVTT without its header, styles, regions, notes, names and settings', () => {
    const vtt = `WEBVTT - title
Kind: captions

STYLE
::cue { background: url(https://example.org/x) }

REGION
id:a

NOTE
00:00:09.000 --> 00:00:10.000
in a note

intro
00:01.000 --> 00:02.000 line:0 position:10% region:a
NOTE this is speech

100:00.000 --> 100:01.000
no minutes that long`
    const { cues } = parseSubtitles(vtt)
    expect(cues).toEqual([{ start: 1, end: 2, text: 'NOTE this is speech' }])
    expect(parseSubtitles('WEBVTT\n00:01.000 --> 00:02.000\nno gap').cues).toHaveLength(1)
    expect(parseSubtitles('WEBVTT').cues).toEqual([])
    expect(toVtt(cues)).not.toMatch(/STYLE|url|region|line:/)
  })
  it('keeps i, b and u, closed; drops every other tag', () => {
    expect(textOf('<I>a</I> <b class="x">c</b> <u.loud>d</u>')).toBe('<i>a</i> <b>c</b> <u>d</u>')
    expect(textOf('<font color="#fff">a</font><v Bob>b</v><c.red>c</c><lang en>d</lang><ruby>e<rt>f</rt></ruby><00:00:01.000>g</>')).toBe('abcdefg')
    expect(textOf('<i><b>a</i> b</b></u>')).toBe('<i><b>a</b></i> b')
    expect(textOf('<i>a <i>b')).toBe('<i>a b</i>')
    expect(textOf('{\\an8}<script>alert(1)</script>')).toBe('alert(1)')
  })
  it('escapes the rest, once, so text can never start a cue', () => {
    expect(textOf('1 < 2 & <3 --> x')).toBe('1 &lt; 2 &amp; &lt;3 --&gt; x')
    expect(textOf('Q&amp;A &lt;i&gt; &bogus;')).toBe('Q&amp;A &lt;i&gt; &amp;bogus;')
    expect(textOf('a\u0000b\u001b')).toBe('ab')
    // tags alone on a line leave no blank line behind, which would end the cue
    expect(textOf('a\n<c></c>\n00:00 b')).toBe('a\n00:00 b')
  })
  it('counts cues it cannot use', () => {
    const cue = (a, b, t) => `${a} --> ${b}\n${t}\n\n`
    const r = parseSubtitles(cue('00:00:02,000', '00:00:01,000', 'x') + cue('00:00:01,000', '00:00:01,000', 'x') + cue('00:00:01,000', '24:00:01,000', 'x') +
      cue('00:00:01,000', '00:00:02,000', '<c>') + cue('00:00:01,000', '00:00:02,000', 'x'.repeat(SUB_LIMITS.cueText + 1)) + cue('00:00:01,000', '00:00:02,000', 'x'.repeat(SUB_LIMITS.cueText)))
    expect(r.dropped).toBe(5)
    expect(r.cues).toHaveLength(1)
  })
  it('refuses text and cue counts over the limits; a torrent\'s own file may be larger', () => {
    expect(() => parseSubtitles('x'.repeat(SUB_LIMITS.text + 1))).toThrow('longer than 400000')
    expect(parseSubtitles('x'.repeat(SUB_LIMITS.text + 1), FILE_SUB_LIMITS)).toEqual({ cues: [], dropped: 0 })
    const many = '0:01.0 --> 0:02.0\nx\n\n'
    expect(parseSubtitles(many.repeat(SUB_LIMITS.cues)).cues).toHaveLength(SUB_LIMITS.cues)
    expect(() => parseSubtitles(many.repeat(SUB_LIMITS.cues + 1))).toThrow('more than 10000')
  })
})

describe('subtitles: writing', () => {
  const cues = [{ start: 1, end: 2.0004, text: 'a' }, { start: 3661.5, end: 3662, text: 'b\nc' }]
  it('writes WebVTT', () => {
    expect(toVtt(cues)).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\na\n\n01:01:01.500 --> 01:01:02.000\nb\nc\n')
  })
  it('moves cues, cutting at zero and leaving out what ends before it', () => {
    expect(toVtt(cues, 0.25)).toContain('00:00:01.250 --> 00:00:02.250')
    expect(toVtt(cues, -1.5)).toContain('00:00:00.000 --> 00:00:00.500\na')
    expect(toVtt(cues, -2.5)).toBe('WEBVTT\n\n01:00:59.000 --> 01:00:59.500\nb\nc\n')
  })
  it('takes only language tags', () => {
    expect(['en', 'eng', 'pt-BR'].map(langTag)).toEqual(['en', 'eng', 'pt-BR'])
    expect(['EN', 'english', 'e', '', null, 'en" x'].map(langTag)).toEqual(Array(6).fill('und'))
  })
})

describe('subtitles: tracks on a video', () => {
  const setup = max => {
    const on = []
    const ready = []
    const tracks = createTracks({ make: (vtt, meta, done) => { const t = { vtt, ...meta }; on.push(t); ready.push(done); return t }, drop: t => { on.splice(on.indexOf(t), 1) }, max })
    return { on, ready, tracks }
  }
  const track = (text, over) => ({ cues: [{ start: 5, end: 6, text }], label: text, lang: 'en', offset: 0, ...over })
  it('keeps one per plugin, the old one until the new one has loaded', () => {
    const { on, ready, tracks } = setup()
    expect(tracks.set('a.x', track('one'))).toBe(true)
    ready[0]()
    tracks.set('a.x', track('two'))
    expect(on.map(t => t.label)).toEqual(['one', 'two'])
    ready[1]()
    expect(on.map(t => t.label)).toEqual(['two'])
    expect(tracks.size).toBe(1)
  })
  it('leaves only the newest when they load out of order or not at all', () => {
    const { on, ready, tracks } = setup()
    for (const t of ['one', 'two', 'three']) tracks.set('a.x', track(t))
    ready[2]()
    expect(on.map(t => t.label)).toEqual(['three'])
    ready[0]()
    ready[1]()
    expect(on.map(t => t.label)).toEqual(['three'])
  })
  it('moves a track from its own times each time', () => {
    const { on, tracks } = setup()
    expect(tracks.offset('a.x', 1)).toBe(false)
    tracks.set('a.x', track('one', { offset: 1 }))
    expect(on[0].vtt).toContain('00:00:06.000')
    expect(tracks.offset('a.x', 2)).toBe(true)
    expect(tracks.offset('a.x', 3)).toBe(true)
    expect(on.at(-1)).toMatchObject({ pid: 'a.x', label: 'one', lang: 'en' })
    expect(on.at(-1).vtt).toContain('00:00:08.000')
  })
  it('tells a plugin what it has on the video, and only its own', () => {
    const { tracks } = setup()
    expect(tracks.get('a.x')).toBeNull()
    tracks.set('a.x', track('one', { offset: 1 }))
    expect(tracks.get('a.x')).toEqual({ label: 'one', offset: 1 }) // no cues, no handles
    tracks.offset('a.x', -2)
    expect(tracks.get('a.x')).toEqual({ label: 'one', offset: -2 })
    expect(tracks.get('b.x')).toBeNull()
    tracks.dispose()
    expect(tracks.get('a.x')).toBeNull()
  })
  it('has a place for a few plugins, and gives them back', () => {
    const { on, tracks } = setup(2)
    tracks.set('a.x', track('a')); tracks.set('b.x', track('b'))
    expect(tracks.set('c.x', track('c'))).toBe(false)
    expect(tracks.set('a.x', track('a2'))).toBe(true)
    tracks.clear('a.x')
    tracks.clear('a.x')
    expect(tracks.set('c.x', track('c'))).toBe(true)
    tracks.prune(new Set(['c.x']))
    expect(on.map(t => t.label)).toEqual(['c'])
    tracks.dispose()
    expect(on).toEqual([])
    expect(tracks.size).toBe(0)
  })
})
