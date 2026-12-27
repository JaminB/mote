import { describe, it, expect } from 'vitest'
import { parseSubtitles, toVtt, langTag, createTracks, createModes, SUB_LIMITS, FILE_SUB_LIMITS } from '../js/subtitles.js'
import { cpuTime } from './cpu.js'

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
  it('reads doubled carriage returns as one line end, and lone ones as line ends', () => {
    for (const nl of ['\r\r\n', '\r\n', '\r']) {
      const r = parseSubtitles(['1', '00:00:01,000 --> 00:00:02,000', 'Hello', 'you', '', '2', '00:00:03,000 --> 00:00:04,000', 'World', ''].join(nl))
      expect(r.cues.map(c => c.text), JSON.stringify(nl)).toEqual(['Hello\nyou', 'World'])
    }
  })
  it('ends a cue only at an empty line, not at one holding spaces', () => {
    expect(parseSubtitles('1\n0:01.0 --> 0:02.0\nOne\n \nTwo\n\nstray\n').cues.map(c => c.text)).toEqual(['One\nTwo'])
    // spaces between two cues still leave them two
    expect(parseSubtitles('1\n0:01.0 --> 0:02.0\nOne\n \n2\n0:03.0 --> 0:04.0\nTwo').cues.map(c => c.text)).toEqual(['One', 'Two'])
  })
  it('decodes numeric and common named character references, once', () => {
    expect(textOf('It&#39;s caf&eacute; &hellip; &#x27;q&#X27; &quot;x&quot; &ndash; &Eacute; &frac12; &#128512;')).toBe('It\'s café … \'q\' "x" – É ½ \u{1f600}')
    expect(textOf('don&#146;t')).toBe('don’t') // Windows-1252, as browsers read it
    expect(textOf('&#60;b&#62; &#x26;lt; &amp;eacute;')).toBe('&lt;b&gt; &amp;lt; &amp;eacute;')
    // nothing that ends a line, no controls, no halves of characters, nothing past the last one
    expect(textOf('a&#10;&#10;&#13;b')).toBe('a   b')
    expect(textOf('a&#0;&#7;&#127;&#129;&#xD800;&#x110000;&#9999999;b')).toBe('ab')
    expect(textOf('&nosuch; &toString; &#12345678;')).toBe('&amp;nosuch; &amp;toString; &amp;#12345678;')
  })
  it('reads times without a fraction', () => {
    expect(parseSubtitles('1\n00:00:01 --> 00:00:02\nA\n00:00:03 --> 00:00:04,5\nB').cues).toEqual([{ start: 1, end: 2, text: 'A' }, { start: 3, end: 4.5, text: 'B' }])
  })
  it.each([['<a, a thousand', '<' + 'a'.repeat(999)], ['<a, all of it', '<' + 'a'.repeat(900000)], ['<', '<'.repeat(900000)], ['{\\', '{\\'.repeat(400000)], ['&#1', '&#1'.repeat(300000)], ['<b>', '<b>'.repeat(300000)], ['line ends', '\r'.repeat(900000)]])('stays linear on text made to be slow: %s', (_, evil) => {
    const one = '0:01.0 --> 0:02.0\n' + evil + '\n\n'
    const text = one.repeat(Math.floor((FILE_SUB_LIMITS.text - 1) / one.length))
    expect(cpuTime(() => parseSubtitles(text, FILE_SUB_LIMITS))).toBeLessThan(1500) // about 0.1 s here
  })
  it('counts cues it cannot use', () => {
    const cue = (a, b, t) => `${a} --> ${b}\n${t}\n\n`
    const r = parseSubtitles(cue('00:00:02,000', '00:00:01,000', 'x') + cue('00:00:01,000', '00:00:01,000', 'x') + cue('00:00:01,000', '24:00:01,000', 'x') +
      cue('00:00:01,000', '00:00:02,000', '<c>') + cue('00:00:01,000', '00:00:02,000', '<font color="#ffffff">word</font> '.repeat(35)) + cue('00:00:01,000', '00:00:02,000', 'x'.repeat(SUB_LIMITS.cueText + 1)) + cue('00:00:01,000', '00:00:02,000', 'x'.repeat(SUB_LIMITS.cueText)))
    expect(r.dropped).toBe(5)
    expect(r.cues.map(c => c.text.length)).toEqual([174, SUB_LIMITS.cueText]) // tags do not count
    expect(parseSubtitles(cue('00:00:01,000', '00:00:02,000', 'x'.repeat(SUB_LIMITS.cueText + 1)), FILE_SUB_LIMITS).cues).toHaveLength(1)
    expect(parseSubtitles(cue('00:00:01,000', '00:00:02,000', 'x'.repeat(FILE_SUB_LIMITS.cueText + 1)), FILE_SUB_LIMITS).dropped).toBe(1)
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
  const setup = (max, attached = true) => {
    const on = []
    const ready = []
    const tracks = createTracks({ make: (vtt, meta, done) => { const t = { vtt, ...meta }; on.push(t); ready.push(done); return t }, drop: t => { on.splice(on.indexOf(t), 1) }, max })
    if (attached) tracks.attach()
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
  it('holds a track until there is a video to put it on', () => {
    const { on, tracks } = setup(undefined, false)
    expect(tracks.set('a.x', track('one'))).toBe(true)
    expect(tracks.offset('a.x', 2)).toBe(true)
    tracks.set('b.x', track('gone'))
    tracks.clear('b.x')
    expect(on).toEqual([])
    expect(tracks.get('a.x')).toEqual({ label: 'one', offset: 2 })
    tracks.attach()
    tracks.attach()
    expect(on.map(t => t.label)).toEqual(['one'])
    expect(on[0].vtt).toContain('00:00:07.000')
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

describe('subtitles: which track shows', () => {
  const setup = (...modes) => {
    const list = modes.map(mode => ({ mode }))
    const m = createModes(() => list)
    const add = () => { const t = { mode: 'hidden' }; list.push(t); return t }
    const drop = t => { m.hide(t); list.splice(list.indexOf(t), 1) }
    return { list, m, add, drop, modes: () => list.map(t => t.mode) }
  }
  it('shows one, and gives its place back to the one before', () => {
    const { m, add, drop, modes } = setup('disabled', 'showing')
    const a = add()
    m.show(a)
    expect(modes()).toEqual(['disabled', 'disabled', 'showing'])
    drop(a)
    expect(modes()).toEqual(['disabled', 'showing'])
  })
  it('goes back past the tracks it replaced', () => {
    const { m, add, drop, modes } = setup('showing')
    const a = add(); m.show(a)
    const b = add(); m.show(b); drop(a) // a new offset: the old track goes once the new one shows
    const c = add(); m.show(c) // another plugin
    drop(b)
    expect(modes()).toEqual(['disabled', 'showing'])
    drop(c)
    expect(modes()).toEqual(['showing'])
  })
  it('leaves alone what the user chose since', () => {
    const off = setup('showing')
    const a = off.add(); off.m.show(a)
    a.mode = 'disabled'
    off.drop(a)
    expect(off.modes()).toEqual(['disabled'])
    const other = setup('showing', 'disabled')
    const b = other.add(); other.m.show(b)
    b.mode = 'disabled'; other.list[1].mode = 'showing'
    other.drop(b)
    expect(other.modes()).toEqual(['disabled', 'showing'])
  })
  it('shows nothing when nothing showed before', () => {
    const { m, add, drop, modes } = setup('disabled')
    const a = add(); m.show(a); drop(a)
    expect(modes()).toEqual(['disabled'])
  })
})

describe('cues that are not there', () => {
  const read = body => parseSubtitles('1\n00:00:01,000 --> 00:00:02,000\n' + body + '\n')
  it('drops a cue of formatting alone', () => {
    for (const body of ['<i></i>', '<b> </b>', '<i>&nbsp;</i>', '<u>\n</u>']) expect(read(body)).toEqual({ cues: [], dropped: 1 })
    expect(read('<i>a</i>').cues[0].text).toBe('<i>a</i>')
  })
  it('drops impossible minutes and seconds, and does not show them as speech', () => {
    for (const time of ['00:61:00.000 --> 00:62:00.000', '00:00:01.000 --> 00:00:75.000', '00:00:60,000 --> 00:01:10,000']) {
      expect(parseSubtitles('A\n' + time + '\nB\n')).toEqual({ cues: [], dropped: 1 })
    }
    expect(parseSubtitles('59:59.000 --> 01:00:00.000\nB').cues).toEqual([{ start: 3599, end: 3600, text: 'B' }])
  })
})

describe('the track a plugin takes the place of', () => {
  const four = () => { const [de, en, mine] = ['showing', 'disabled', 'disabled'].map(mode => ({ mode })); return { de, en, mine, modes: createModes(() => [de, en, mine]) } }
  it('is the one showing before the new one was added, not one the browser turned on because of it', () => {
    const { de, en, mine, modes } = four()
    modes.adding(mine)
    en.mode = 'showing' // Chrome does this when a track is added and en is the browser's language
    modes.show(mine)
    expect([de.mode, en.mode, mine.mode]).toEqual(['disabled', 'disabled', 'showing'])
    modes.hide(mine)
    expect([de.mode, en.mode, mine.mode]).toEqual(['showing', 'disabled', 'disabled'])
  })
  it('is none when subtitles were off, whatever the browser turned on', () => {
    const { de, en, mine, modes } = four()
    de.mode = 'disabled'
    modes.adding(mine)
    en.mode = 'showing'
    modes.show(mine)
    modes.hide(mine)
    expect([de.mode, en.mode]).toEqual(['disabled', 'disabled'])
  })
  it('is the one the user picked while the new one was loading', () => {
    const { de, en, mine, modes } = four()
    modes.adding(mine)
    de.mode = 'disabled'; en.mode = 'showing'
    modes.show(mine)
    modes.hide(mine)
    expect([de.mode, en.mode]).toEqual(['disabled', 'showing'])
  })
})
