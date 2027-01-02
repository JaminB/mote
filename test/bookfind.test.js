// Search in the book: what matches, in what order, how many, and that a long book is read again.
import { describe, it, expect, vi } from 'vitest'
import { cleanChapter } from '../js/bookclean.js'
import { createFinder, findNotes, fold, shownText, isWhole, context, matches, FIND, FIND_TEXT } from '../js/bookfind.js'

const tree = body => cleanChapter(`<html><body>${body}</body></html>`).root
const finder = (bodies, over = {}) => {
  const load = vi.fn(async i => bodies[i] == null ? null : tree(bodies[i]))
  return { load, ...createFinder({ count: bodies.length, load, total: 1000, ...over }) }
}
const words = async (bodies, q) => (await finder(bodies).find(q)).hits.map(h => [h.item, h.at, h.to, h.whole, h.word])

describe('what matches', () => {
  it('whole words first, then parts of words, each in the order of the book', async () => {
    expect(await words(['<p>thereafter there</p>', '<p>There.</p>'], 'there')).toEqual([[0, 11, 16, true, 'there'], [1, 0, 5, true, 'There'], [0, 0, 5, false, 'there']])
  })
  it('case and accents are not looked at, either way', async () => {
    expect(await words(['<p>Éléonore and ELEONORE, Ångström</p>'], 'éleonore')).toEqual([[0, 0, 8, true, 'Éléonore'], [0, 13, 21, true, 'ELEONORE']])
    expect(await words(['<p>Ångström</p>'], 'angstrom')).toHaveLength(1)
    expect(await words(['<p>o’clock and “so”</p>'], 'o\'clock')).toHaveLength(1)
    expect(await words(['<p>hy­phen</p>'], 'hyphen')).toEqual([[0, 0, 7, true, 'hy­phen']])
    expect(await words(['<p>ﬁne</p>'], 'fine')).toEqual([[0, 0, 3, true, 'ﬁne']])
    expect(await words(['<p>Сергей</p>'], 'сергеи')).toEqual([]) // another letter, not an accent
    expect(await words(['<p>がか</p>'], 'か')).toHaveLength(1)
  })
  it('scripts without spaces: every character is a word', async () => {
    expect(await words(['<p>東京都庁舎</p>'], '都庁')).toEqual([[0, 2, 4, true, '都庁']])
    expect(await words(['<p>ภาษาไทย</p>'], 'ไทย')).toEqual([[0, 4, 7, true, 'ไทย']])
    expect([isWhole('a東b', 1, 2), isWhole('abc', 1, 2), isWhole('a b', 0, 1), isWhole('𝒜b', 2, 3)]).toEqual([true, false, true, false])
  })
  it('a phrase runs over italics and line ends, not over two paragraphs', async () => {
    expect(await words(['<p>the <i>quiet</i>\n   house</p>'], 'the quiet house')).toEqual([[0, 0, 18, true, 'the quiet house']])
    expect(await words(['<p>the end</p><p>of it</p>'], 'end of')).toEqual([])
  })
  it('looks only at what is shown, and counts as the book is counted', async () => {
    const body = '<script>secret</script><p style="display:none">secret</p><p>a secret</p>'
    expect(await words([body], 'secret')).toEqual([[0, 14, 20, true, 'secret']])
    expect(shownText(tree('<p>a</p><div><p>b</p></div><br/><p>c</p>')).text).toBe('a\u0001b\u0001c\u0001')
  })
  it('nothing for no words, and nothing in an item that is not there', async () => {
    const f = finder([null, '<p>x</p>'])
    expect(await f.find('   ')).toEqual({ hits: [], more: false })
    expect(f.load).not.toHaveBeenCalled()
    expect((await f.find('x')).hits).toHaveLength(1)
  })
  it('the line around a hit is cut at words and within its paragraph', () => {
    const text = 'an earlier paragraph\u0001' + 'one two three four five six seven eight nine ten NEEDLE and then some more words that run on well past what one line of the card has room for'
    const at = text.indexOf('NEEDLE')
    const c = context(text, at, at + 6)
    expect(c.word).toBe('NEEDLE')
    expect(c.before.startsWith('…')).toBe(true)
    expect(c.before.endsWith('nine ten ')).toBe(true)
    expect(c.after.startsWith(' and then')).toBe(true)
    expect(c.after.endsWith('…')).toBe(true)
    expect(context('ab\u0001cd ef\u0001gh', 3, 5)).toEqual({ before: '', word: 'cd', after: ' ef' })
  })
})

describe('how much, and how it is read', () => {
  it('at most 500, and says that there are more; whole words push parts out', async () => {
    const many = await finder([`<p>${'cat '.repeat(400)}</p>`, `<p>${'cats '.repeat(400)}</p>`]).find('cat')
    expect([many.hits.length, many.more, many.hits.filter(h => h.whole).length]).toEqual([FIND.hits, true, 400])
    const f = finder([`<p>${'cat '.repeat(600)}</p>`, '<p>cat</p>'])
    const all = await f.find('cat')
    expect([all.hits.length, all.more, f.load.mock.calls.length]).toEqual([500, true, 1]) // enough: the rest is not read
    expect((await finder(['<p>cat</p>']).find('cat')).more).toBe(false)
  })
  it('holds the words of a book of up to 16 million characters; a longer one is read again', async () => {
    const short = finder(['<p>a</p>', '<p>b</p>'], { total: FIND.held })
    await short.find('a'); await short.find('b')
    expect([short.load.mock.calls.length, short.held()]).toEqual([2, 2])
    const long = finder(['<p>a</p>', '<p>b</p>'], { total: FIND.held + 1 })
    const reading = vi.fn()
    await long.find('a', { reading }); await long.find('b', { reading })
    expect([long.load.mock.calls.length, long.held(), reading.mock.calls.length]).toEqual([4, 0, 4])
  })
  it('works in small steps and stops when another word is typed', async () => {
    let t = 0
    const pause = vi.fn(async () => {})
    const f = finder([`<p>${'é word '.repeat(20_000)}</p>`, '<p>word</p>'], { pause, now: () => (t += 20) })
    await f.find('nothing')
    expect(pause.mock.calls.length).toBeGreaterThan(4)
    let n = 0
    expect(await f.find('word', { stale: () => ++n > 3 })).toBe(null)
    expect(await f.find('word', { stale: () => true })).toBe(null)
  })
  it('one and a half million characters are searched in good time', async () => {
    const chapter = `<p>${'Ünd so the lamps were lit along the quay again. '.repeat(780)}</p>`
    const f = finder(Array(40).fill(chapter), { total: 1.5e6 })
    const start = performance.now()
    expect((await f.find('lantern')).hits).toEqual([])
    expect((await f.find('lamps were lit')).hits).toHaveLength(500)
    expect(performance.now() - start).toBeLessThan(8000)
  })
  it('a long text is folded with pauses', async () => {
    const pause = vi.fn(async () => {})
    const out = await fold('é'.repeat(FIND.chunk * 2 + 5), pause)
    expect([out.f.length, out.at.length, pause.mock.calls.length]).toEqual([FIND.chunk * 2 + 5, FIND.chunk * 2 + 6, 2])
    expect([...matches({ f: 'abab', at: null }, 'ab')].map(m => m.from)).toEqual([0, 2])
  })
})

describe('the reader\'s notes', () => {
  it('are searched too', async () => {
    const rows = [['a', 1, 5, 5, 0, 'quote'], ['b', 2, 40, 50, 0, 'lamp in the quote', 'Ask about the Lamp.'], ['c', 2, 90, 99, 0, 'q', 'nothing here']]
    expect(await findNotes(rows, 'lamp')).toEqual([{ c: 40, note: true, before: 'Ask about the ', word: 'Lamp', after: '.' }])
    expect([await findNotes(rows, ''), await findNotes(undefined, 'x')]).toEqual([[], []])
  })
  it('the words of the issue', () => {
    expect([FIND_TEXT.count(17), FIND_TEXT.count(1), FIND_TEXT.count(500, true), FIND_TEXT.nothing('nerwes'), FIND_TEXT.note, FIND_TEXT.reading]).toEqual([
      '17 places · nothing you type here leaves this device', '1 place · nothing you type here leaves this device', '500 and more places · nothing you type here leaves this device',
      'Nothing in this book for "nerwes".', 'your note', 'Reading the book for the first search…'])
  })
})
