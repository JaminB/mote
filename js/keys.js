// Keyboard shortcuts as a pure decision: (key event, UI state) -> action name. app.js only
// performs the action, so which key does what in which state is unit-tested here.
//
// ctx: { theater, modal, typing, onControl }
//   typing     focus is in a text field: only Escape is ours
//   onControl  focus is on a button or the native <video> controls, which already use Space and
//              the arrow keys; taking those keys there would fire twice or fight the browser

const TYPING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT'])
export const isTypingTarget = el => !!el && (TYPING_TAGS.has(el.tagName) || el.isContentEditable === true)

const THEATER_LETTERS = { k: 'toggle', f: 'fullscreen', n: 'next', p: 'prev' }
const THEATER_NATIVE = { ' ': 'toggle', ArrowLeft: 'seek-back', ArrowRight: 'seek-forward' }

export function keyAction (ev, ctx = {}) {
  const key = ev?.key
  if (!key) return null
  // a modal (share, open) can sit above the theater: Escape closes the topmost layer
  if (key === 'Escape') return ctx.modal ? 'close-modal' : ctx.theater ? 'close-theater' : null
  if (ev.ctrlKey || ev.metaKey || ev.altKey || ctx.typing || ctx.modal) return null
  if (ctx.theater) {
    if (key in THEATER_NATIVE) return ctx.onControl ? null : THEATER_NATIVE[key]
    return THEATER_LETTERS[key.toLowerCase()] || null
  }
  return key === '/' ? 'focus-search' : null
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

// Tab inside an open dialog: where focus is sent instead of the browser's default, or null to leave
// the key alone. The dialog itself is focusable (so a click on its text does not drop focus to the
// page behind it), and from there Shift+Tab would otherwise walk out backwards.
export const trapMove = ({ shift, inside, onRoot, onFirst, onLast } = {}) =>
  !inside ? 'first' : shift ? (onFirst || onRoot ? 'last' : null) : onLast ? 'first' : null
// A remembered file row belongs to one torrent: it is never restored into another torrent's list.
export const rowToRefocus = (want, hash) => want && want.hash === hash ? want.idx : null

export const SEEK_STEP = 10 // seconds per arrow press
