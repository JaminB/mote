// "your marks" on a book's page: the newest three and, on a press, all of them. They are shown from what is kept, so they can be
// read while the book's file is not here. The words are markwords.js's.
import { h } from './ui.js'
import { MARK_TEXT, countMarks, countLine, markLine, newestMarks } from './markwords.js'

const FEW = 3

/**
 * files: [{ key, name, rows, facts }], the texts of a book; whole: a Set of keys whose list is open, which a press changes;
 * open(key, c): opens the reader at a place; again(): draws the page again. -> an element, or null where there is no mark.
 */
export function marksSection ({ files, whole, open, again, now = Date.now() }) {
  const list = files.map(f => ({ ...f, count: countMarks(f.rows) })).filter(f => f.count.total)
  if (!list.length) return null
  return h('section', { class: 'dsec ymarks' }, h('h2', {}, MARK_TEXT.title), ...list.flatMap(f => {
    const shown = f.rows.filter(r => r[1] <= 2)
    const all = whole.has(f.key)
    const rows = all ? shown : newestMarks(shown, FEW)
    return [
      list.length > 1 && h('p', { class: 'small' }, f.name),
      h('ul', {}, ...rows.map(r => {
        const line = markLine(r, f.facts, { now, kind: true })
        return h('li', {}, h('button', { type: 'button', data: { k: 'mark:' + r[0] }, onclick: () => open(f.key, r[2]) },
          h('span', { class: 'q' }, line.words), line.note && h('span', { class: 'nt' }, line.note), h('small', {}, line.small)))
      })),
      h('p', { class: 'small' }, countLine(f.count), shown.length > FEW && ' · ',
        shown.length > FEW && h('button', { class: 'link', type: 'button', data: { k: 'marks:' + f.key }, 'aria-expanded': String(all), onclick: () => { if (all) whole.delete(f.key); else whole.add(f.key); again() } }, all ? 'only the newest' : MARK_TEXT.all))
    ].filter(Boolean)
  }))
}
