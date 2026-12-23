import { describe, it, expect } from 'vitest'
import { theaterTakesFocus, afterTheaterFocus, afterModalFocus, trapMove, rowToRefocus } from '../js/keys.js'
import { keyAction, isTypingTarget, SEEK_STEP, menuOwnsKeys, menuClosesOnFocusOut } from '../js/keys.js'
import { backdropCloses, BACKDROP } from '../js/keys.js'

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
  it('Escape closes an open menu first, above a dialog, the theater and the full-screen player', () => {
    expect(keyAction(k('Escape'), { menu: true })).toBe('close-menu')
    expect(keyAction(k('Escape'), { menu: true, modal: true, theater: true, full: true })).toBe('close-menu')
    expect(keyAction(k('Escape'), { menu: false, modal: true })).toBe('close-modal')
  })
  it('the menu owns Escape only while the focus is in it, and closes when the focus leaves it', () => {
    expect(menuOwnsKeys(true, true)).toBe(true)
    expect(menuOwnsKeys(true, false)).toBe(false) // `/` moved to the search field: Escape is the field's
    expect(menuOwnsKeys(false, true)).toBe(false)
    expect(keyAction(k('Escape'), { menu: menuOwnsKeys(true, false), typing: true })).toBe(null)
    expect(keyAction(k('Escape'), { menu: menuOwnsKeys(true, false), modal: true })).toBe('close-modal')
    expect(menuClosesOnFocusOut(true, false)).toBe(true)
    expect(menuClosesOnFocusOut(true, true)).toBe(false) // from an item to the button or another item
    expect(menuClosesOnFocusOut(false, false)).toBe(false)
  })

  it('/ focuses the open input on the page, never while typing or in an overlay', () => {
    expect(keyAction(k('/'))).toBe('focus-search')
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
  it('Tab wraps at the ends of a dialog and never leaves it', () => {
    const t = (at, shift, own = 3) => trapMove({ inside: true, at, shift, own })
    expect(t(2)).toBe(0)
    expect(t(0, true)).toBe(2)
    for (const [at, shift] of [[0], [1], [1, true], [2, true]]) expect(t(at, shift)).toBe(null) // the browser's own Tab
    // a dialog with one control: both directions stay on it
    expect(t(0, false, 1)).toBe(0)
    expect(t(0, true, 1)).toBe(0)
    expect(t(-1)).toBe(null) // on something in it that Tab does not stop at
    expect(trapMove({ inside: true, onRoot: true })).toBe(null) // nothing to go to
  })
  it('Tab goes round through the dialog and the question from another bridge', () => {
    const t = (at, shift) => trapMove({ inside: true, at, shift, bar: 3, own: 2 })
    expect(t(4)).toBe(0) // the dialog's last -> allow
    expect(t(2)).toBe(3) // always deny -> the dialog's first
    expect(t(3, true)).toBe(2)
    expect(t(0, true)).toBe(4)
    for (const [at, shift] of [[0], [1], [3], [1, true], [2, true], [4, true]]) expect(t(at, shift)).toBe(null)
  })
  it('Tab from the dialog itself stays inside in both directions', () => {
    expect(trapMove({ shift: true, inside: true, onRoot: true, own: 2 })).toBe(1) // would walk out backwards
    expect(trapMove({ inside: true, onRoot: true, own: 2 })).toBe(null) // forwards lands on the first control anyway
    expect(trapMove({ inside: true, onRoot: true, bar: 3, own: 2 })).toBe(0)
  })
  it('Tab with focus outside the dialog is pulled in', () => {
    expect(trapMove({ inside: false, own: 2 })).toBe(0)
    expect(trapMove({ shift: true, inside: false, bar: 3, own: 2 })).toBe(3) // the dialog, not the question
    expect(trapMove({ inside: false, bar: 3 })).toBe(0)
    expect(trapMove()).toBe(null)
  })
  it('a remembered row is only restored into its own torrent', () => {
    expect(rowToRefocus({ hash: 'a', idx: 5 }, 'a')).toBe(5)
    expect(rowToRefocus({ hash: 'a', idx: 0 }, 'a')).toBe(0)
    expect(rowToRefocus({ hash: 'a', idx: 5 }, 'b')).toBe(null) // another torrent is on screen now
    expect(rowToRefocus(null, 'a')).toBe(null)
  })
  it('closing a dialog above the theater hands focus to the theater', () => {
    expect(afterModalFocus(true, false, true)).toBe('theater') // opener is behind the theater
    expect(afterModalFocus(true, false, false)).toBe('theater')
    expect(afterModalFocus(true, true, true)).toBe('opener') // opened from inside the theater (share)
    expect(afterModalFocus(false, false, true)).toBe('opener')
    expect(afterModalFocus(false, false, false)).toBe('none')
  })
})

describe('an audiobook in the dock', () => {
  const at = (key, ev = {}, ctx = {}) => keyAction({ key, ...ev }, { book: true, ...ctx })
  it('plays, skips and changes chapter from any screen', () => {
    expect([at(' '), at('k'), at('ArrowLeft'), at('ArrowRight'), at('/')]).toEqual(['book-toggle', 'book-toggle', 'book-back', 'book-ahead', 'focus-search'])
    expect([at('ArrowLeft', { shiftKey: true }), at('ArrowRight', { shiftKey: true }), at(' ', { shiftKey: true })]).toEqual(['book-prev', 'book-next', null])
  })
  it('leaves keys alone where they mean something else', () => {
    for (const ctx of [{ typing: true }, { onControl: true }, { modal: true }, { book: false }]) expect(at(' ', {}, ctx)).toBeNull()
    expect(at('ArrowLeft', { altKey: true })).toBeNull() // the browser's own Back
    expect(at('ArrowLeft', {}, { theater: true })).toBe('seek-back')
    expect(at('x')).toBeNull()
  })
  it('f opens and closes the full-screen player; Escape closes it, after a dialog above it', () => {
    expect(at('f')).toBe('dock-full')
    expect(at('F')).toBeNull() // Shift+F is not ours
    expect(at('f', {}, { theater: true })).toBe('fullscreen') // the theater's own
    expect(at('f', {}, { typing: true })).toBeNull()
    expect(keyAction({ key: 'Escape' }, { full: true })).toBe('dock-full')
    expect(keyAction({ key: 'Escape' }, { full: true, modal: true })).toBe('close-modal')
    expect(keyAction({ key: 'Escape' }, { full: true, theater: true })).toBe('close-theater')
  })
})

describe('a press on the backdrop around a dialog', () => {
  const out = (t, x = 10, y = 10) => ({ onBackdrop: true, t, x, y })
  const inn = (t, x = 300, y = 300) => ({ onBackdrop: false, t, x, y })

  it('closes on a plain press and release on the backdrop (a mouse click or a tap)', () => {
    expect(backdropCloses({ down: out(1000), up: out(1120), pointer: true })).toBe(true)
    expect(backdropCloses({ down: out(1000, 10, 10), up: out(1080, 16, 14), pointer: true })).toBe(true)
  })
  it('stays open when the press started inside the dialog and was released outside', () => {
    expect(backdropCloses({ down: inn(1000), up: out(1100), pointer: true })).toBe(false)
  })
  it('stays open when the press started outside and was released inside', () => {
    expect(backdropCloses({ down: out(1000), up: inn(1100), pointer: true })).toBe(false)
  })
  it('stays open after a press held down on the backdrop', () => {
    expect(backdropCloses({ down: out(1000), up: out(1000 + BACKDROP.holdMs), pointer: true })).toBe(true)
    expect(backdropCloses({ down: out(1000), up: out(1001 + BACKDROP.holdMs), pointer: true })).toBe(false)
    expect(backdropCloses({ down: out(1000), up: out(4000), pointer: true })).toBe(false)
  })
  it('stays open after a drag across the backdrop', () => {
    expect(backdropCloses({ down: out(1000, 10, 10), up: out(1100, 10 + BACKDROP.slopPx, 10), pointer: true })).toBe(true)
    expect(backdropCloses({ down: out(1000, 10, 10), up: out(1100, 10 + BACKDROP.slopPx + 1, 10), pointer: true })).toBe(false)
    expect(backdropCloses({ down: out(1000, 10, 10), up: out(1100, 200, 300), pointer: true })).toBe(false)
  })
  it('stays open for a pointer click whose press or release it did not see', () => {
    expect(backdropCloses({ down: null, up: out(1100), pointer: true })).toBe(false)
    expect(backdropCloses({ down: out(1000), up: null, pointer: true })).toBe(false)
    expect(backdropCloses({ pointer: true })).toBe(false)
  })
  it('stays open when the release belongs to another pointer (a mouse and a finger are each primary)', () => {
    expect(backdropCloses({ down: { ...out(1000), id: 1 }, up: { ...out(1100), id: 1 }, pointer: true })).toBe(true)
    expect(backdropCloses({ down: { ...out(1000), id: 1 }, up: { ...out(1100), id: 7 }, pointer: true })).toBe(false)
  })
  it('closes on a click from the keyboard or from code (Escape), whatever press came before', () => {
    expect(backdropCloses({ down: inn(1000), up: inn(1100), pointer: false })).toBe(true)
    expect(backdropCloses({ down: null, up: null, pointer: false })).toBe(true)
    expect(backdropCloses()).toBe(true)
  })
})
