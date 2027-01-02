import { describe, it, expect } from 'vitest'
import { marksText, marksFileName, plainLine } from '../js/marktext.js'

const AT = Date.UTC(2027, 0, 3, 12) / 1000
const facts = { n: 1000, toc: [[0, 'Chapter 1', 0], [0, 'Chapter 2', 400]] }

describe('marks as a text file', () => {
  it('is one Markdown file: the title, the chapters, what was marked and the notes', () => {
    const rows = [['b', 2, 500, 520, AT, 'the lamp', 'why?\nwho?\n\nlater'], ['a', 1, 10, 10, AT, 'It was late'], ['c', 2, 600, 610, AT, 'a door'], ['z', 7, 1, 1, AT, 'of a later version']]
    expect(marksText({ title: 'The Salt Road', author: 'Mara Vell', rows, facts })).toBe(`# The Salt Road

Mara Vell

1 bookmark, 2 highlights, 1 with a note

## chapter 1

> It was late

*bookmark · 1 % · 3 January 2027*

## chapter 2

> the lamp

why?\\
who?

later

*highlight · 50 % · 3 January 2027*

> a door

*highlight · 60 % · 3 January 2027*
`)
    expect(marksText({ title: '', rows: [['a', 1, 1, 1, AT, '']] })).toBe('# A book without a title\n\n1 bookmark\n\n*bookmark · 3 January 2027*\n')
  })
  it('a hostile quote, title or note is only text', () => {
    const bad = ['![](https://x.example/p.png)', '<img src=x onerror=alert(1)>', '[a](javascript:b)', '# head', '- item', '1. one', '<!-- x', '`code`', '![[embed]]', '{{x}}', 'www.x.example', 'a@b.example', '&lt;b&gt;', '| a |', '=====', '---']
    for (const s of bad) {
      const text = marksText({ title: s, author: s, rows: [['a', 2, 1, 2, AT, s, 'x\n' + s]] })
      // what is left once every escaped character is taken out holds nothing that Markdown or HTML reads
      const bare = text.replace(/\\[^\n]/g, '').replace(/&(amp|lt|gt);/g, '').replace(/^(# |> )/gm, '').replace(/^\*highlight.*\*$/gm, '')
      expect([s, /[<>`[\]!|#{}@=]|:\/\/|www\./.test(bare), /^\s*([-+*]|\d+[.)])\s/m.test(bare)]).toEqual([s, false, false])
    }
    expect(plainLine('a\u202eb\u2028c\nd\u0000')).toBe('ab c d')
    expect(plainLine('It was 3.5 - not 4, (really).')).toBe('It was 3.5 - not 4, (really).')
  })
  it('the file has a name every system takes, and one of its own', () => {
    const taken = new Set()
    expect(['The Salt Road', 'The salt road', '../..\\x:y*?"<>|', ' .. ', 'a\u202egpj.exe', 'CON', 'é'.repeat(200)].map(t => marksFileName(t, taken))).toEqual(['The Salt Road - marks.md', 'The salt road - marks 2.md', 'x y - marks.md', 'book - marks.md', 'agpj.exe - marks.md', 'CON - marks.md', 'é'.repeat(80) + ' - marks.md'])
  })
})
