// Keyboard shortcuts as a pure decision: (key event, UI state) -> action name. app.js only
// performs the action, so which key does what in which state is unit-tested here.
//
// ctx: { theater, modal, typing, onControl, book, music, full }
//   typing     focus is in a text field: only Escape is ours
//   onControl  focus is on a button or the native <video> controls, which already use Space and
//              the arrow keys; taking those keys there would fire twice or fight the browser

const TYPING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT'])
export const isTypingTarget = el => !!el && (TYPING_TAGS.has(el.tagName) || el.isContentEditable === true)

//   book       an audiobook is in the dock: its keys work on every screen
//   full       the dock is open as the full-screen player
const BOOK_KEYS = { ' ': 'book-toggle', k: 'book-toggle', f: 'dock-full', ArrowLeft: 'book-back', ArrowRight: 'book-ahead' }
const BOOK_SHIFT = { ArrowLeft: 'book-prev', ArrowRight: 'book-next' }

//   music      a song is in the dock, or on its way there: the same, and its letters work with the focus on a control
//              too, since the press that started a song leaves the focus on its title. Not while a menu is open. A key
//              held down acts once ('held' does nothing)
const MUSIC_KEYS = { ' ': 'music-toggle', k: 'music-toggle', f: 'dock-full', s: 'music-shuffle', r: 'music-repeat', q: 'music-queue' }
const MUSIC_SHIFT = { ArrowLeft: 'music-prev', ArrowRight: 'music-next' }
function musicKey (ev, ctx) {
  const letter = ev.key !== ' ' && ev.key.length === 1
  if ((ctx.onControl && !letter) || ctx.menu || ctx.remote === 'none') return null
  const action = ev.shiftKey ? MUSIC_SHIFT[ev.key] : MUSIC_KEYS[ev.key.toLowerCase()] // caps lock changes nothing
  return action ? (ev.repeat ? 'held' : action) : null
}

const THEATER_LETTERS = { k: 'toggle', f: 'fullscreen', n: 'next', p: 'prev' }
const THEATER_NATIVE = { ' ': 'toggle', ArrowLeft: 'seek-back', ArrowRight: 'seek-forward' }

const GLOBAL_KEYS = { '/': 'focus-search' }

//   reader     a book is open to be read: its keys are the only ones, what each does is reading.js readerDoes's to say.
//              { controls }: its controls or a card have the page, so Tab moves among them
const READ_KEYS = { ArrowLeft: 'read-left', ArrowRight: 'read-right', ArrowUp: 'read-up', ArrowDown: 'read-down', ' ': 'read-next', PageDown: 'read-next', PageUp: 'read-prev', Enter: 'read-ok', Backspace: 'read-way', c: 'read-contents', b: 'read-bookmark', '/': 'read-search', t: 'read-type', f: 'read-full', '-': 'read-smaller' }
const READ_SHIFT = { ArrowLeft: 'read-far-left', ArrowRight: 'read-far-right', ' ': 'read-prev', Enter: 'read-hit-prev' }
function readerKey (ev, ctx) {
  if (ev.key === 'Tab') return ctx.reader.controls || ev.shiftKey ? null : 'read-up'
  if (ctx.onControl && (ev.key === ' ' || ev.key === 'Enter')) return null // the button's own
  if (ev.key === '+') return 'read-larger' // with Shift on one keyboard, without it on another
  const name = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key // caps lock changes nothing
  return (ev.shiftKey ? READ_SHIFT : READ_KEYS)[name] ?? null
}

/** The topmost layer, which Escape closes; so do Back in the Android app and the browser's own way out of full screen. */
export const closes = ctx => ctx.menu ? 'close-menu' : ctx.modal ? 'close-modal' : ctx.peers ? 'close-peers' : ctx.theater ? 'close-theater' : ctx.queue ? 'close-queue' : ctx.full ? 'dock-full' : ctx.search ? 'close-search' : ctx.opening ? 'stop-opening' : null

/**
 * Every key keyAction answers, by where it works: what docs/playing.md must describe (test/docs-content.test.js
 * reads this, and keys.test.js checks it against keyAction). bookShift, musicShift: with Shift held.
 */
export const SHORTCUT_KEYS = Object.freeze({
  everywhere: Object.freeze([...Object.keys(GLOBAL_KEYS), 'Escape']),
  theater: Object.freeze([...Object.keys(THEATER_NATIVE), ...Object.keys(THEATER_LETTERS)]),
  book: Object.freeze(Object.keys(BOOK_KEYS)),
  bookShift: Object.freeze(Object.keys(BOOK_SHIFT)),
  reader: Object.freeze([...Object.keys(READ_KEYS), '+']),
  readerShift: Object.freeze(Object.keys(READ_SHIFT)),
  music: Object.freeze(Object.keys(MUSIC_KEYS)),
  musicShift: Object.freeze(Object.keys(MUSIC_SHIFT))
})

//   peers      the peers' panel is open, over the player or at the dock
//   queue      the queue is open in the playing view, full: the dock fills the window
//   menu       a menu (the library scope switch) is open: it is the topmost layer
//   remote     the remote is open over the page: 'in' (the focus is in it, or it covers the page) |
//              'out' (on something of the page) | 'none' (nowhere: the page's player does not answer) | falsy.
//              Its keys are its own (pad-mount.js stepKey), so none of the page's works there
export function keyAction (ev, ctx = {}) {
  const key = ev?.key
  if (!key) return null
  // a modal (share, open) can sit above the theater: Escape closes the topmost layer
  if (key === 'Escape') return closes(ctx) || (ctx.reader && !ctx.typing ? 'read-escape' : null) || (ctx.remote ? (ctx.typing ? (ctx.remote === 'in' ? 'leave-field' : null) : 'close-remote') : null)
  // the browser's own find sees only the piece of the book that is drawn: in a book, this is the book's search
  if (ctx.reader && (ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey && !ctx.modal && ctx.remote !== 'in' && key.toLowerCase() === 'f') return 'read-search'
  if (ev.ctrlKey || ev.metaKey || ev.altKey || ctx.typing || ctx.modal || ctx.remote === 'in') return null
  if (ctx.reader) return readerKey(ev, ctx)
  if (ctx.theater) {
    if (key in THEATER_NATIVE) return ctx.onControl ? null : THEATER_NATIVE[key]
    return THEATER_LETTERS[key.toLowerCase()] || null
  }
  if (key in GLOBAL_KEYS) return GLOBAL_KEYS[key]
  if (ctx.music) return musicKey(ev, ctx)
  return ctx.book && !ctx.onControl && ctx.remote !== 'none' ? (ev.shiftKey ? BOOK_SHIFT : BOOK_KEYS)[key] || null : null
}

// Focus decisions, kept pure so they are tested.
// The theater may take focus when it opens unless focus is already inside it, or a dialog sits above it.
export const theaterTakesFocus = (focusInTheater, modalOpen) => !focusInTheater && !modalOpen
// Where focus goes when the theater closes. The view usually re-rendered while it was open, so the
// control that opened it is gone: fall back to that file's row, then to the view itself.
export const afterTheaterFocus = (openerAlive, rowFound) => openerAlive ? 'opener' : rowFound ? 'row' : 'view'
// When a dialog closes above an open theater, focus belongs in the theater, not behind it.
export const afterModalFocus = (theaterOpen, openerInTheater, openerAlive) =>
  theaterOpen && !openerInTheater ? 'theater' : openerAlive ? 'opener' : 'none'

// Where focus goes when the question of another bridge is answered and its card goes.
export const afterAskFocus = ({ dialog, remote, theater }) => dialog ? 'dialog' : theater ? 'theater' : remote ? 'remote' : 'view'

// Tab inside an open dialog: which control focus is sent to instead of the browser's default, or null to
// leave the key alone. The question from another bridge (#askbar) is reachable from every dialog but stands
// apart from it in the document: `bar` controls there and `own` in the dialog make one ring, the bar's
// first. at: the focused control's place in it, -1 for none of them. The dialog itself is focusable (so
// a click on its text does not drop focus to the page behind it), and from there Shift+Tab would
// otherwise walk out backwards.
export const trapMove = ({ shift, inside, onRoot, at = -1, bar = 0, own = 0 } = {}) => {
  const n = bar + own
  if (!n) return null
  if (!inside) return own ? bar : 0
  if (onRoot) return shift ? n - 1 : bar ? 0 : null // forwards lands on the dialog's first control anyway
  if (at < 0) return null
  const first = at < bar ? 0 : bar; const last = (at < bar ? bar : n) - 1
  if (shift) return at === first ? (at + n - 1) % n : null
  return at === last ? (at + 1) % n : null
}
// An open menu owns Escape only while the focus is in it (its button or its items): after `/` moved to the
// search field, or a dialog opened above it, Escape belongs to that, and pulling the focus back would be wrong.
export const menuOwnsKeys = (open, focusInside) => !!open && !!focusInside
// Focus left the menu and its button (Tab, a click elsewhere, a plugin's frame, a dialog): it closes, and the
// focus stays where it went. next: the element taking focus, null when it left the page or went into a frame.
export const menuClosesOnFocusOut = (open, nextInside) => !!open && !nextInside
// A press on the dark backdrop around a dialog closes it, but only a plain one: pressed and released on the
// backdrop itself, quickly and in place. A press that starts in the dialog (selecting the text of a field,
// a drag) and ends outside fires `click` on the backdrop, their common ancestor; so does one that starts
// outside and ends in it, and a press held down or dragged across the backdrop. None of those close it.
// down/up: { id (pointerId), type (pointerType), onBackdrop, t (ms), x, y } of a primary pointer's pointerdown/pointerup,
// null when none was seen; a mouse and a finger can each be primary at once, so a release counts only for the press of
// its own pointer. pointer: the click came from a pointer (detail > 0); a click from the keyboard or from code (Escape)
// always closes. The hold limit is for a mouse or pen only: a browser sends a touch's click only for a tap anyway, and a
// slow tap (a motor delay, a longer touch-and-hold setting) must still close.
export const BACKDROP = { holdMs: 500, slopPx: 10 }
export const backdropCloses = ({ down, up, pointer } = {}) => {
  if (!pointer) return true
  if (!down?.onBackdrop || !up?.onBackdrop || down.id !== up.id) return false
  if (down.type !== 'touch' && up.t - down.t > BACKDROP.holdMs) return false
  return Math.hypot(up.x - down.x, up.y - down.y) <= BACKDROP.slopPx
}
// A dialog that must not go unseen: the second click of a double click that opened it, and any in its first moment.
export const backdropSlip = (detail, age) => detail > 1 || (detail === 1 && !(age >= 500)) // 0: Escape, no pointer
// Where a pointer event was, for the backdrop: its target is the backdrop and the point is not over the dialog. A touch
// is captured by the element it went down on, so a finger lifted over the dialog still targets the backdrop; the hit
// test at the point (hitInDialog) is what tells.
export const onBackdrop = ({ isBackdropTarget, hitInDialog } = {}) => !!isBackdropTarget && !hitInDialog
// A press is held from its pointerdown until its pointerup. While one is held, another pointer's pointerdown starts
// no new press, and a click (the other pointer's) does not forget it: a finger tapping while the mouse button is held
// must not replace or wipe the mouse's press.
export const pressHeld = (down, up) => !!down && !up
export const pressStarts = (down, up, id) => !pressHeld(down, up) || down.id === id
// A remembered file row belongs to one torrent: it is never restored into another torrent's list.
export const rowToRefocus = (want, hash) => want && want.hash === hash ? want.idx : null

export const SEEK_STEP = 10 // seconds per arrow press
