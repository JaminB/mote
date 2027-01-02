import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { theaterTakesFocus, afterTheaterFocus, afterModalFocus, afterAskFocus, trapMove, rowToRefocus } from '../js/keys.js'
import { keyAction, closes, isTypingTarget, SEEK_STEP, menuOwnsKeys, menuClosesOnFocusOut, SHORTCUT_KEYS } from '../js/keys.js'
import { backdropCloses, BACKDROP, onBackdrop, pressHeld, pressStarts, backdropSlip } from '../js/keys.js'

const k = (key, mods = {}) => ({ key, ...mods })

describe('afterAskFocus: the card of another bridge is answered', () => {
  it('the dialog above, the film, the open remote, else the page', () => {
    expect(afterAskFocus({ dialog: true, remote: true })).toBe('dialog')
    expect(afterAskFocus({ theater: true })).toBe('theater')
    expect(afterAskFocus({ remote: true })).toBe('remote')
    expect(afterAskFocus({})).toBe('view')
  })
})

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
  const out = (t, x = 10, y = 10, more) => ({ id: 1, type: 'mouse', onBackdrop: true, t, x, y, ...more })
  const inn = (t, x = 300, y = 300, more) => ({ id: 1, type: 'mouse', onBackdrop: false, t, x, y, ...more })
  const finger = { id: 7, type: 'touch' }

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
    expect(backdropCloses({ down: out(1000), up: out(1100), pointer: true })).toBe(true)
    expect(backdropCloses({ down: out(1000), up: out(1100, 10, 10, finger), pointer: true })).toBe(false)
  })
  it('lets a slow tap of a finger close (no hold limit for touch); the mouse and a pen keep it', () => {
    expect(backdropCloses({ down: out(1000, 10, 10, finger), up: out(2500, 10, 10, finger), pointer: true })).toBe(true)
    expect(backdropCloses({ down: out(1000, 10, 10, finger), up: out(1100, 40, 10, finger), pointer: true })).toBe(false)
    expect(backdropCloses({ down: out(1000, 10, 10, finger), up: inn(1100, 10, 10, finger), pointer: true })).toBe(false)
    expect(backdropCloses({ down: out(1000), up: out(2500), pointer: true })).toBe(false)
    const pen = { id: 3, type: 'pen' }
    expect(backdropCloses({ down: out(1000, 10, 10, pen), up: out(2500, 10, 10, pen), pointer: true })).toBe(false)
  })
  it('closes on a click from the keyboard or from code (Escape), whatever press came before', () => {
    expect(backdropCloses({ down: inn(1000), up: inn(1100), pointer: false })).toBe(true)
    expect(backdropCloses({ down: null, up: null, pointer: false })).toBe(true)
    expect(backdropCloses()).toBe(true)
  })
})

describe('where a pointer event was, for the backdrop', () => {
  it('is on the backdrop when it targets the backdrop and the point is not over the dialog', () => {
    expect(onBackdrop({ isBackdropTarget: true, hitInDialog: false })).toBe(true)
  })
  it('is not when the target is the backdrop but the hit is in the dialog (a finger captured by the backdrop)', () => {
    expect(onBackdrop({ isBackdropTarget: true, hitInDialog: true })).toBe(false)
  })
  it('is not when the target is inside the dialog', () => {
    expect(onBackdrop({ isBackdropTarget: false, hitInDialog: true })).toBe(false)
    expect(onBackdrop({ isBackdropTarget: false, hitInDialog: false })).toBe(false)
    expect(onBackdrop()).toBe(false)
  })
})

describe('a pointerdown on a dialog\'s backdrop starting a press', () => {
  const mouseDown = { id: 1, onBackdrop: true, t: 1000, x: 10, y: 10 }
  it('starts one when no press is held', () => {
    expect(pressStarts(null, null, 1)).toBe(true)
    expect(pressStarts(null, null, 7)).toBe(true)
  })
  it('starts one when the last press was released', () => {
    expect(pressStarts(mouseDown, { ...mouseDown, t: 1100 }, 7)).toBe(true)
  })
  it('starts one again for the same pointer', () => {
    expect(pressStarts(mouseDown, null, 1)).toBe(true)
  })
  it('does not replace a held press of another pointer (a finger while the mouse button is down)', () => {
    expect(pressStarts(mouseDown, null, 7)).toBe(false)
  })
  it('counts a press as held from its pointerdown until its pointerup (a click then keeps it)', () => {
    expect(pressHeld(mouseDown, null)).toBe(true)
    expect(pressHeld(mouseDown, { ...mouseDown, t: 1100 })).toBe(false)
    expect(pressHeld(null, null)).toBe(false)
  })
})

describe('SHORTCUT_KEYS: every key keyAction answers, by where (docs/playing.md describes each)', () => {
  const ev = (key, extra = {}) => ({ key, ...extra })
  // printable ASCII and the named keys a keyboard sends
  const CANDIDATES = [...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)), 'Escape', 'Enter', 'Tab', 'Backspace', 'Delete',
    'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'F1', 'F11', 'MediaPlayPause']
  const same = (list, k) => list.includes(k)
  // the player's letters work in either case; a book's keys as typed
  const anyCase = (list, k) => list.some(x => x === k || (x.length === 1 && x.toLowerCase() === k.toLowerCase()))
  it.each([
    // Escape closes the topmost layer, so with nothing open it does nothing (below)
    ['everywhere', {}, k => same(SHORTCUT_KEYS.everywhere, k) && k !== 'Escape'],
    ['in the video player', { theater: true }, k => anyCase(SHORTCUT_KEYS.theater, k) || k === 'Escape'],
    ['with a book in the dock', { book: true }, k => same(SHORTCUT_KEYS.book, k) || (same(SHORTCUT_KEYS.everywhere, k) && k !== 'Escape')],
    ['with a song in the dock', { music: true }, k => anyCase(SHORTCUT_KEYS.music, k) || (same(SHORTCUT_KEYS.everywhere, k) && k !== 'Escape')]
  ])('%s: the list and keyAction agree', (_, ctx, listed) => {
    for (const k of CANDIDATES) expect([k, keyAction(ev(k), ctx) !== null]).toEqual([k, listed(k)])
  })
  it('with Shift, a book takes exactly bookShift', () => {
    for (const k of CANDIDATES.filter(k => k.length > 1 && k !== 'Escape')) expect([k, keyAction(ev(k, { shiftKey: true }), { book: true }) !== null]).toEqual([k, SHORTCUT_KEYS.bookShift.includes(k)])
  })
  it('with Shift, a song takes exactly musicShift', () => {
    for (const k of CANDIDATES.filter(k => k !== 'Escape' && k !== '/')) expect([k, keyAction(ev(k, { shiftKey: true }), { music: true }) !== null]).toEqual([k, SHORTCUT_KEYS.musicShift.includes(k)])
  })
  it('in an open book, its keys are the only ones, Tab brings its controls, and Escape leaves it', () => {
    const book = { reader: {} }
    for (const k of CANDIDATES) expect([k, keyAction(ev(k), { ...book, theater: false, music: true }) !== null]).toEqual([k, anyCase(SHORTCUT_KEYS.reader, k) || k === 'Tab' || k === 'Escape'])
    for (const k of CANDIDATES.filter(k => k !== '+')) expect([k, keyAction(ev(k, { shiftKey: true }), book) !== null]).toEqual([k, SHORTCUT_KEYS.readerShift.includes(k) || k === 'Escape'])
    expect(['ArrowLeft', 'PageDown', 'Enter', 'Tab', 'Escape'].map(k => keyAction(ev(k), book))).toEqual(['read-left', 'read-next', 'read-ok', 'read-up', 'read-escape'])
    expect([' ', 'ArrowRight'].map(k => keyAction(ev(k, { shiftKey: true }), book))).toEqual(['read-prev', 'read-far-right'])
    expect(['Backspace', 'C', 't', 'f', '+', '-'].map(k => keyAction(ev(k), book))).toEqual(['read-way', 'read-contents', 'read-type', 'read-full', 'read-larger', 'read-smaller'])
    expect(keyAction(ev('+', { shiftKey: true }), book)).toBe('read-larger')
    // among its controls: Tab moves, and a button has its own Space and Enter
    expect([keyAction(ev('Tab'), { reader: { controls: true } }), keyAction(ev(' '), { ...book, onControl: true }), keyAction(ev('ArrowLeft'), { ...book, onControl: true })]).toEqual([null, null, 'read-left'])
    // what lies over it goes first, and the browser's own shortcuts stay
    expect([keyAction(ev('Escape'), { ...book, modal: true }), keyAction(ev('Escape'), { ...book, menu: true }), keyAction(ev('ArrowLeft', { ctrlKey: true }), book), keyAction(ev('ArrowLeft'), { ...book, modal: true })]).toEqual(['close-modal', 'close-menu', null, null])
  })
  it('Escape closes whichever layer is open', () => {
    expect(SHORTCUT_KEYS.everywhere).toContain('Escape')
    for (const ctx of [{ menu: true }, { modal: true }, { theater: true }, { full: true }]) expect(keyAction(ev('Escape'), ctx)).not.toBeNull()
  })
  it('is frozen', () => {
    expect(Object.isFrozen(SHORTCUT_KEYS)).toBe(true)
    expect(Object.isFrozen(SHORTCUT_KEYS.theater)).toBe(true)
  })
})

describe('keys while a song is in the dock', () => {
  const on = (key, ctx = {}, ev = {}) => keyAction({ key, ...ev }, { music: true, ...ctx })
  it('play, full screen, shuffle, repeat, and the songs around it', () => {
    expect([' ', 'k', 'K', 'f', 's', 'S', 'r'].map(key => on(key))).toEqual(['music-toggle', 'music-toggle', 'music-toggle', 'dock-full', 'music-shuffle', 'music-shuffle', 'music-repeat'])
    expect(on('ArrowLeft', {}, { shiftKey: true })).toBe('music-prev')
    expect(on('ArrowRight', {}, { shiftKey: true })).toBe('music-next')
    expect(on('ArrowLeft')).toBeNull() // the page scrolls
    expect(on('s', { full: true })).toBe('music-shuffle')
    expect([on('q'), on('Q', { full: true, queue: true })]).toEqual(['music-queue', 'music-queue'])
  })
  it('a focused control keeps Space and the arrows, not the letters', () => {
    expect(on(' ', { onControl: true })).toBeNull()
    expect(on('ArrowRight', { onControl: true }, { shiftKey: true })).toBeNull()
    for (const key of ['k', 'f', 's', 'r', 'q']) expect(on(key, { onControl: true })).not.toBeNull()
  })
  it('nothing while typing, under a dialog, with a modifier, or while the remote has the keys', () => {
    for (const key of [' ', 'k', 'f', 's', 'r']) {
      for (const ctx of [{ typing: true }, { modal: true }, { remote: 'in' }, { remote: 'none' }, { menu: true }]) expect(on(key, ctx)).toBeNull()
      for (const mod of ['ctrlKey', 'metaKey', 'altKey']) expect(on(key, {}, { [mod]: true })).toBeNull()
    }
    expect(on('s', { remote: 'out' })).toBe('music-shuffle')
  })
  it('the video player above it has its own keys', () => {
    expect(on('k', { theater: true })).toBe('toggle')
    expect(on('s', { theater: true })).toBeNull()
  })
  it('a key held down acts once', () => {
    expect(on('s', {}, { repeat: true })).toBe('held')
    expect(on('ArrowRight', {}, { shiftKey: true, repeat: true })).toBe('held')
    expect(on('x', {}, { repeat: true })).toBeNull()
  })
  it('a book has no shuffle or repeat', () => {
    for (const key of ['s', 'r', 'q']) expect(keyAction({ key }, { book: true })).toBeNull()
  })
})

describe('the playing view and what lies over it', () => {
  it('closes from the top: menu, dialog, the peers, queue, view', () => {
    const all = { menu: true, modal: true, peers: true, queue: true, full: true, search: true, opening: true }
    for (const [k, act] of [['menu', 'close-menu'], ['modal', 'close-modal'], ['peers', 'close-peers'], ['queue', 'close-queue'], ['full', 'dock-full'], ['search', 'close-search'], ['opening', 'stop-opening']]) {
      expect([keyAction({ key: 'Escape' }, all), closes(all)]).toEqual([act, act])
      all[k] = false
    }
    expect(closes(all)).toBeNull()
  })
  it('every caller hands over all that can lie open: the keyboard and the app\'s Back close the same thing', () => {
    const names = [...new Set([...String(closes).matchAll(/ctx\.(\w+)/g)].map(m => m[1]))]
    expect(names).toContain('peers')
    const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8')
    // each call up to the end of its context; the one that only asks about the letters of music has no layers
    const calls = app.split(/\bkeyAction\(/).slice(1).map(rest => rest.slice(0, rest.search(/\}\)/))).filter(c => !c.startsWith('ev, { music: true'))
    expect(calls).toHaveLength(2)
    for (const c of calls) expect(names.filter(n => !new RegExp('\\b' + n + ':').test(c))).toEqual([])
  })
  it('the peers over a film close before the film', () => {
    expect(keyAction({ key: 'Escape' }, { theater: true, peers: true, onControl: true })).toBe('close-peers')
  })
})

describe('the remote open over the page', () => {
  const esc = ctx => keyAction({ key: 'Escape' }, ctx)
  it('Escape closes it, after what lies above it', () => {
    expect(esc({ remote: 'in' })).toBe('close-remote')
    expect(esc({ remote: 'out' })).toBe('close-remote')
    expect(esc({ remote: 'in', modal: true })).toBe('close-modal')
    expect(esc({ remote: 'in', full: true })).toBe('dock-full')
  })
  it('in a field Escape only leaves the field; the page\'s own field sees to itself', () => {
    expect(esc({ remote: 'in', typing: true })).toBe('leave-field')
    expect(esc({ remote: 'out', typing: true })).toBeNull()
  })
  it('none of the page\'s keys work from inside it', () => {
    for (const key of ['/', ' ', 'k', 'f', 'ArrowLeft', 'ArrowRight']) {
      expect(keyAction({ key }, { remote: 'in', book: true })).toBeNull()
      expect(keyAction({ key, shiftKey: true }, { remote: 'in', book: true })).toBeNull()
    }
  })
  it('with the focus nowhere the player here does not answer, the search does', () => {
    for (const key of [' ', 'k', 'f', 'ArrowLeft', 'ArrowRight']) for (const shiftKey of [false, true]) expect(keyAction({ key, shiftKey }, { remote: 'none', book: true })).toBeNull()
    expect(keyAction({ key: '/' }, { remote: 'none', book: true })).toBe('focus-search')
    expect(esc({ remote: 'none' })).toBe('close-remote')
  })
  it('beside it the page keeps its keys', () => {
    expect(keyAction({ key: ' ' }, { remote: 'out', book: true })).toBe('book-toggle')
    expect(keyAction({ key: '/' }, { remote: 'out' })).toBe('focus-search')
  })
})

describe('the backdrop of a dialog that must not go unseen', () => {
  it('ignores the second click of a double click, and every click in its first 500 ms', () => {
    expect(backdropSlip(1, 500)).toBe(false)
    expect(backdropSlip(1, 499)).toBe(true)
    expect(backdropSlip(2, 5000)).toBe(true)
    expect(backdropSlip(1, undefined)).toBe(true)
    expect(backdropSlip(0, 10)).toBe(false) // Escape
  })
})

describe('the search of a book', () => {
  it('opens with /, Ctrl+F or Cmd+F while a book is open, and Shift+Enter goes back a hit', () => {
    const book = { reader: {} }
    expect([keyAction({ key: '/' }, book), keyAction({ key: 'f', ctrlKey: true }, book), keyAction({ key: 'F', metaKey: true }, book), keyAction({ key: 'Enter', shiftKey: true }, book)])
      .toEqual(['read-search', 'read-search', 'read-search', 'read-hit-prev'])
    for (const ev of [{ key: 'f', ctrlKey: true, altKey: true }, { key: 'f', ctrlKey: true, shiftKey: true }, { key: 'g', ctrlKey: true }]) expect(keyAction(ev, book)).toBe(null)
    expect(keyAction({ key: 'f', ctrlKey: true }, {})).toBe(null)
    expect(keyAction({ key: 'f', ctrlKey: true }, { ...book, modal: true })).toBe(null)
    expect(keyAction({ key: 'Enter', shiftKey: true }, { ...book, onControl: true })).toBe(null)
  })
})
