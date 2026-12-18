import { describe, it, expect } from 'vitest'
import { theaterTakesFocus, afterTheaterFocus, afterModalFocus } from '../js/keys.js'
import { keyAction, isTypingTarget, SEEK_STEP } from '../js/keys.js'

const k = (key, mods = {}) => ({ key, ...mods })

describe('keyAction', () => {
  it('ignores empty events', () => {
    expect(keyAction(undefined)).toBe(null)
    expect(keyAction({})).toBe(null)
  })

  it('Escape closes the topmost layer (modal over theater), even while typing', () => {
    expect(keyAction(k('Escape'), { theater: true, modal: true })).toBe('close-modal')
    expect(keyAction(k('Escape'), { theater: true })).toBe('close-theater')
    expect(keyAction(k('Escape'), { modal: true, typing: true })).toBe('close-modal')
    expect(keyAction(k('Escape'), {})).toBe(null)
  })

  it('/ focuses the open input on the page, never while typing or in an overlay', () => {
    expect(keyAction(k('/'))).toBe('focus-open')
    expect(keyAction(k('/'), { typing: true })).toBe(null)
    expect(keyAction(k('/'), { modal: true })).toBe(null)
    expect(keyAction(k('/'), { theater: true })).toBe(null)
    expect(keyAction(k('/', { ctrlKey: true }))).toBe(null)
  })

  it('maps theater keys', () => {
    const ctx = { theater: true }
    expect(keyAction(k(' '), ctx)).toBe('toggle')
    expect(keyAction(k('k'), ctx)).toBe('toggle')
    expect(keyAction(k('K'), ctx)).toBe('toggle')
    expect(keyAction(k('ArrowLeft'), ctx)).toBe('seek-back')
    expect(keyAction(k('ArrowRight'), ctx)).toBe('seek-forward')
    expect(keyAction(k('f'), ctx)).toBe('fullscreen')
    expect(keyAction(k('n'), ctx)).toBe('next')
    expect(keyAction(k('p'), ctx)).toBe('prev')
    expect(keyAction(k('x'), ctx)).toBe(null)
    expect(keyAction(k('ArrowUp'), ctx)).toBe(null)
  })

  it('leaves Space and arrows to a focused control but keeps the letters', () => {
    const ctx = { theater: true, onControl: true }
    expect(keyAction(k(' '), ctx)).toBe(null)
    expect(keyAction(k('ArrowLeft'), ctx)).toBe(null)
    expect(keyAction(k('ArrowRight'), ctx)).toBe(null)
    expect(keyAction(k('k'), ctx)).toBe('toggle')
    expect(keyAction(k('n'), ctx)).toBe('next')
  })

  it('stays out of the way of modifiers, text fields and modals', () => {
    expect(keyAction(k('f', { ctrlKey: true }), { theater: true })).toBe(null)
    expect(keyAction(k('n', { metaKey: true }), { theater: true })).toBe(null)
    expect(keyAction(k('p', { altKey: true }), { theater: true })).toBe(null)
    expect(keyAction(k('k'), { theater: true, typing: true })).toBe(null)
    expect(keyAction(k(' '), { theater: true, modal: true })).toBe(null)
  })

  it('seeks in 10 second steps', () => expect(SEEK_STEP).toBe(10))
})

describe('isTypingTarget', () => {
  it.each([
    [{ tagName: 'INPUT' }, true], [{ tagName: 'TEXTAREA' }, true], [{ tagName: 'SELECT' }, true],
    [{ tagName: 'DIV', isContentEditable: true }, true], [{ tagName: 'BUTTON' }, false],
    [{ tagName: 'VIDEO' }, false], [null, false], [undefined, false]
  ])('%j -> %s', (el, want) => expect(isTypingTarget(el)).toBe(want))
})

describe('focus decisions', () => {
  it('the theater takes focus only when nothing above it or inside it has it', () => {
    expect(theaterTakesFocus(false, false)).toBe(true)
    expect(theaterTakesFocus(true, false)).toBe(false)
    expect(theaterTakesFocus(false, true)).toBe(false) // a dialog is open above: leave focus there
    expect(theaterTakesFocus(true, true)).toBe(false)
  })
  it('closing the theater prefers the opener, then the file row, then the view', () => {
    expect(afterTheaterFocus(true, true)).toBe('opener')
    expect(afterTheaterFocus(true, false)).toBe('opener')
    expect(afterTheaterFocus(false, true)).toBe('row')
    expect(afterTheaterFocus(false, false)).toBe('view')
  })
  it('closing a dialog above the theater hands focus to the theater', () => {
    expect(afterModalFocus(true, false, true)).toBe('theater') // opener is behind the theater
    expect(afterModalFocus(true, false, false)).toBe('theater')
    expect(afterModalFocus(true, true, true)).toBe('opener') // opened from inside the theater (share)
    expect(afterModalFocus(false, false, true)).toBe('opener')
    expect(afterModalFocus(false, false, false)).toBe('none')
  })
})
