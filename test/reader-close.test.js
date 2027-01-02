import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// app.js wants a whole browser, so the two functions are run as they stand, with the few things they touch.
const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8')
const cut = name => { const at = app.indexOf(`\nfunction ${name} (`); return app.slice(at, app.indexOf('\n}', at) + 2) }

function page (search = false) {
  const el = () => ({ hidden: false, inert: false, isConnected: true, classList: { toggle () {}, remove () {} }, setAttribute () {}, style: { setProperty () {} }, replaceChildren () {}, focus () { if (!this.inert) this.focused = true }, offsetHeight: 0 })
  const parts = { '#skip': el(), 'header.top': el(), view: el(), dock: el(), rlayer: el(), readerLayer: el(), button: el() }
  parts.rlayer.hidden = true
  // the address is still the book's while it is closed from inside
  const RD = { at: { open: () => true }, opener: { el: parts.button } }
  const nothing = () => {}
  const made = new Function('$', 'view', 'dock', 'rlayer', 'readerLayer', 'RD', 'REMOTE_FULL', 'REMOTE_LOW', 'document', 'endReader', 'paintReads', 'refreshSection', 'gc', 'updateViewing', 'byFocusKey', 'FL',
    `${cut('fitRemote')}\n${cut('shutReader')}\nreturn { fitRemote, shutReader }`)(
    s => parts[s], parts.view, parts.dock, parts.rlayer, parts.readerLayer, RD, { matches: false }, { matches: false }, { body: el() }, nothing, nothing, nothing, nothing, nothing, nothing, { find: { open: search } })
  return { parts, ...made, inert: () => ['#skip', 'header.top', 'view', 'dock'].map(k => parts[k].inert) }
}

describe('the page under a book', () => {
  it('is out of reach while the book is open', () => {
    const p = page()
    p.fitRemote()
    expect(p.inert()).toEqual([true, true, true, true])
  })
  it('can be used again once the book is closed from inside, before the address has changed', () => {
    const p = page()
    p.fitRemote()
    p.shutReader()
    expect(p.inert()).toEqual([false, false, false, false])
    expect(p.parts.button.focused).toBe(true)
  })
  it('is the search\'s to hold back while that is open: the header and the dock stay free', () => {
    const p = page(true)
    p.fitRemote()
    expect(p.inert()).toEqual([true, true, true, true])
    p.shutReader()
    expect(p.inert()).toEqual([false, false, true, false])
  })
})
