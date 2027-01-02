// Which links are notes, and what a note says as plain text.
import { describe, it, expect } from 'vitest'
import { cleanChapter, pieces } from '../js/bookclean.js'
import { findLink, noteOf, NOTE_MAX } from '../js/booknote.js'

const tree = body => cleanChapter(`<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>${body}</body></html>`, { entry: r => r }).root
/** The note behind the first link of `body`; notes: where its target stands, when not in the body itself. */
function note (body, notes = null, id = 'n1') {
  const here = tree(body)
  const to = (function first (n) { if (n.attrs?.['data-to']) return n.attrs['data-to']; for (const c of n.children ?? []) { const got = first(c); if (got) return got } return null })(here)
  return noteOf({ link: findLink(here, to), trees: pieces(notes ? tree(notes) : here), id })
}
const got = (body, notes) => note(body, notes)?.parts ?? null

describe('a note of an EPUB 3 book', () => {
  it('is what the book calls one', () => {
    expect(note('<p>Michaelmas<a epub:type="noteref" href="#n1">1</a></p><aside epub:type="footnote" id="n1"><p>The 29th of September.</p><p>A quarter day.</p></aside>'))
      .toEqual({ label: 'note 1', parts: ['The 29th of September.', 'A quarter day.'], cut: false })
    expect(note('<p><a epub:type="noteref" href="notes.xhtml#n1">see the note</a></p>', '<div id="n1">Words.</div>')).toEqual({ label: 'note', parts: ['Words.'], cut: false })
    // the note's own number, which leads back, is no part of its words
    expect(got('<a epub:type="noteref" href="#n1">2</a>', '<section epub:type="endnotes"><ol><li epub:type="endnote" id="n1"><a href="x#r">2.</a> Said twice<br/>and again. <a epub:type="backlink" href="x#r">back</a></li></ol></section>'))
      .toEqual(['Said twice', 'and again.'])
    expect(got('<a epub:type="noteref" href="#n1">*</a>', '<aside epub:type="rearnote"><p id="n1"><a href="x#r">↩</a>Inside.</p></aside>')).toEqual(['Inside.'])
    expect(note('<a epub:type="noteref" href="#n1">[†]</a>', '<p id="n1">Sign.</p>').label).toBe('note †')
  })
})

describe('the older ways of writing one', () => {
  const notes = '<div><p id="n1"><a href="x#r1">[1]</a> An old note.</p></div>'
  it('a bracketed number, a sign, or a raised number that leads to a short block', () => {
    for (const a of ['<a href="x#n1">[1]</a>', '<a href="x#n1">(12)</a>', '<a href="x#n1">1)</a>', '<a href="x#n1">*</a>', '<a href="x#n1">‡</a>', '<sup><a href="x#n1">3</a></sup>', '<a href="x#n1"><sup>iv</sup></a>', '<a class="footnote-ref" href="x#n1">3</a>']) {
      expect([a, got(`<p>word${a}</p>`, notes)]).toEqual([a, ['An old note.']])
    }
    expect(note('<a href="#fn1">4</a>', '<p id="fn1">By its id.</p>', 'fn1')).toMatchObject({ label: 'note 4' })
  })
  it('an empty anchor stands for the block around it; a term for what is said of it', () => {
    expect(got('<a href="x#n1">[1]</a>', '<p><a id="n1"></a>The block around.</p>')).toEqual(['The block around.'])
    expect(got('<a href="x#n1">[1]</a>', '<dl><dt id="n1">1</dt><dd>Defined.</dd></dl>')).toEqual(['Defined.'])
    expect(got('<a href="x#n1">[1]</a>', '<table><tr id="n1"><td>a</td><td>b</td></tr></table>')).toEqual(['a b'])
  })
  it('is a jump, not a note: words, page numbers, the way back, a chapter', () => {
    const jumps = [
      ['<a href="x#n1">the second chapter</a>', notes],
      ['<a href="x#page12">12</a>', '<p><a id="page12"></a>A page an index names.</p>'],
      ['<a href="x#n1">1</a>', '<p><sup><a id="n1">1</a></sup> The mark in the text.</p>'], // back from the notes
      ['<a href="x#n1">[1]</a>', '<p><sup id="n1">1</sup> The mark.</p>'],
      ['<a href="x#noteref1">[1]</a>', '<p id="noteref1">The place of the mark.</p>'],
      ['<a epub:type="backlink" href="x#n1">[1]</a>', notes],
      ['<a href="x#n1">[1]</a>', '<h2 id="n1">Chapter</h2>'],
      ['<a href="x#n1">[1]</a>', `<div id="n1"><p>${'long '.repeat(900)}</p></div>`],
      ['<a href="x#n1">[1]</a>', '<p>nothing by that name</p>'],
      ['<a href="x#n1">[1]</a>', '<span id="n1"></span>'],
      ['<aside epub:type="footnote"><a href="x#n1">[1]</a></aside>', notes]
    ]
    for (const [a, where] of jumps) expect([a, where, got(a, where)]).toEqual([a, where, null])
    expect(noteOf({ link: null, trees: [], id: 'n1' })).toBe(null)
    expect(note('<a href="x#n1">[1]</a>', notes, '')).toBe(null)
  })
  it('a note too long for a card is cut, and says so', () => {
    const long = note('<a epub:type="noteref" href="#n1">1</a>', `<aside epub:type="footnote" id="n1"><p>${'word '.repeat(2500)}</p><p>never shown</p></aside>`)
    expect(long.cut).toBe(true)
    expect(long.parts).toHaveLength(1)
    expect(long.parts[0].length).toBeLessThanOrEqual(NOTE_MAX + 2)
    expect(long.parts[0].endsWith('word …')).toBe(true)
  })
})
