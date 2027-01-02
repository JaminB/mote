import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'

// app.js wants a whole browser, so its functions are run as they stand, with the few things they touch.
const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8')
const cut = name => { const at = app.indexOf(`\nfunction ${name} (`); return app.slice(at, app.indexOf('\n}', at) + 2) }

const carry = (reading, m) => {
  const done = vi.fn(() => true)
  const made = new Function('RM', 'padPastLayer', 'readerKeys', 'padKey', 'padText', 'fieldKind', 'padField', 'document', 'REFUSED_VIEWS', 'viewNow', 'KEY_ACTIONS', 'PAD_ACTIONS', `${cut('padCarry')}\nreturn padCarry`)(
    { at: { open: () => false } }, () => false, () => reading ? {} : null, done, done, () => null, () => ({}), {}, new Set(), () => 'home', { 'focus-search': done }, { submit: done })
  return [made(m), done.mock.calls.length]
}

describe('a phone’s message while a book is open', () => {
  it('types nothing and searches nothing under the book', () => {
    for (const m of [{ t: 'text', v: 'a' }, { t: 'submit' }]) expect(carry(true, m)).toEqual([false, 0])
    expect(carry(true, { t: 'search' })).toEqual([false, 0])
    expect(carry(false, { t: 'text', v: 'a' })).toEqual([true, 1])
  })
})
