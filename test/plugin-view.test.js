import { describe, it, expect } from 'vitest'
import { check, render, VIEW_LIMITS, COMPONENTS } from '../js/plugin-view.js'
import { h } from './fakedom.js'

const H = 'a'.repeat(40)
const ctx = { hosts: ['archive.org'], assets: new Set(['cover.png', 'x.js']), thumbs: true, perms: new Set(['open', 'player.control']) }

describe('plugin-view: check', () => {
  it('accepts every component in its proper place', () => {
    const tree = {
      type: 'stack',
      children: [
        { type: 'heading', text: 'Books', count: 2, level: 2 },
        { type: 'heading', text: 'Big', level: 1 },
        { type: 'text', text: 'hello', tone: 'dim', size: 'small', mono: true },
        { type: 'back', label: 'books', action: { route: '' } },
        { type: 'detail', title: 'A book', subtitle: 'someone', lines: ['1h'], image: 'asset:cover.png', square: true, children: [{ type: 'button', label: 'play', action: { play: { h: H, i: 0 }, at: 5 }, icon: 'play' }, { type: 'link', label: 'more', action: { open: 'magnet:?xt=urn:btih:' + H } }] },
        { type: 'shelf', title: 'Shelf', count: 1, square: true, children: [{ type: 'tile', title: 'T', subtitle: 's', image: 'thumb:' + H, progress: 0.5, badge: 'new', action: { route: 'book/' + H } }] },
        { type: 'list', title: 'Chapters', children: [{ type: 'item', title: 'One', subtitle: 's', meta: ['1:00'], number: '1', progress: 0.2, current: true, action: 'pick', actions: [{ type: 'button', label: 'x', action: { event: 'x', value: { a: 1 } }, small: true, style: 'secondary' }] }] },
        { type: 'chips', items: ['a', 'b'] },
        { type: 'notice', text: 'n' },
        { type: 'empty', text: 'nothing' },
        { type: 'meter', value: 0.3, label: 'done' },
        { type: 'image', src: 'https://archive.org/services/img/x', alt: 'cover' },
        { type: 'image', src: 'data:image/png;base64,iVBORw0KGgo=', alt: 'dot' },
        { type: 'tabs', items: [{ label: 'all', action: { route: '' }, current: true }, { label: 'auth', action: { route: 'authors' } }] },
        { type: 'form', submit: { label: 'search', action: 'find' }, children: [{ type: 'input', name: 'q', label: 'Search', kind: 'search', placeholder: 'title' }, { type: 'select', name: 's', label: 'Sort', value: 'b', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }, { type: 'toggle', name: 't', label: 'only', checked: true, hint: 'h' }, { type: 'text', text: 'help' }] },
        { type: 'row', children: [{ type: 'input', name: 'q2', label: 'Live', action: 'live' }, { type: 'select', name: 's2', label: 'S', options: [{ value: 'a', label: 'A' }], action: 'sel' }, { type: 'toggle', name: 't2', label: 'T', action: 'tog' }] }
      ]
    }
    const out = check(tree, ctx)
    expect(out.children[4].children[0].action).toEqual({ play: { h: H, i: 0 }, at: 5 })
    expect(out.children[6].children[0].action).toEqual({ event: 'pick' })
    expect(out.children[11].src).toBe('https://archive.org/services/img/x')
    expect(COMPONENTS).toContain('form')
  })

  it('refuses scripts, handlers, styles, foreign images and odd shapes', () => {
    const bad = [
      [{ type: 'script', text: 'x' }, 'unknown component'],
      [{ type: 'text', text: 'x', onclick: 'alert(1)' }, 'unknown property "onclick"'],
      [{ type: 'text', text: 'x', style: 'position:fixed' }, 'unknown property "style"'],
      [{ type: 'text', text: 'x', html: '<b>' }, 'unknown property "html"'],
      [{ type: 'text', text: 5 }, 'must be text'],
      [{ type: 'text' }, 'needs "text"'],
      [{ type: 'text', text: 'x'.repeat(VIEW_LIMITS.text + 1) }, 'longer than'],
      [{ type: 'image', src: 'https://evil.org/x.png', alt: '' }, 'declared hosts'],
      [{ type: 'image', src: 'http://archive.org/x.png', alt: '' }, 'declared hosts'],
      [{ type: 'image', src: 'javascript:alert(1)', alt: '' }, 'declared hosts'],
      [{ type: 'image', src: 'data:text/html;base64,PHNjcmlwdD4=', alt: '' }, 'only base64'],
      [{ type: 'image', src: 'asset:x.js', alt: '' }, 'names no image'],
      [{ type: 'image', src: 'asset:none.png', alt: '' }, 'names no image'],
      [{ type: 'image', src: 'thumb:zz', alt: '' }, 'thumb: images'],
      [{ type: 'image', src: 'not a url', alt: '' }, 'not an image reference'],
      [{ type: 'image', src: 5, alt: '' }, 'image reference'],
      [{ type: 'button', label: 'x', action: { route: 'javascript:alert(1)' } }, 'route must be a path'],
      [{ type: 'button', label: 'x', action: { route: '../../settings' } }, 'route must be a path'],
      [{ type: 'button', label: 'x', action: { route: 'x'.repeat(65) } }, 'route must be a path'],
      [{ type: 'button', label: 'x', action: { route: 'a/'.repeat(8) + 'a' } }, 'route must be a path'],
      [{ type: 'button', label: 'x', action: { route: 'a', event: 'b' } }, 'only event and value'],
      [{ type: 'button', label: 'x', action: { route: 'a', open: 'b' } }, 'route must be a path'],
      [{ type: 'button', label: 'x', action: { href: 'x' } }, 'is not an action'],
      [{ type: 'button', label: 'x', action: {} }, 'is not an action'],
      [{ type: 'button', label: 'x', action: 'has space' }, 'short simple name'],
      [{ type: 'button', label: 'x', action: 5 }, 'must be an action'],
      [{ type: 'button', label: 'x', action: { event: 5 } }, 'short simple name'],
      [{ type: 'button', label: 'x', action: { event: 'e', value: 'x'.repeat(3000) } }, 'too large'],
      [{ type: 'button', label: 'x', action: { open: 5 } }, 'open must be'],
      [{ type: 'button', label: 'x', action: { play: { h: 'x', i: 0 } } }, 'play needs'],
      [{ type: 'button', label: 'x', action: { play: { h: H, i: 0 }, at: -1 } }, 'at must be seconds'],
      [{ type: 'button', label: 'x', action: { at: 1 } }, 'is not an action'],
      [{ type: 'heading', text: 'x', count: 'many' }, 'must be a number'],
      [{ type: 'text', text: 'x', mono: 'yes' }, 'true or false'],
      [{ type: 'text', text: 'x', tone: 'red' }, 'must be one of'],
      [{ type: 'chips', items: 'a' }, 'list of at most 50'],
      [{ type: 'shelf', title: 's', children: [{ type: 'button', label: 'x', action: 'a' }] }, 'a button cannot go here'],
      [{ type: 'stack', children: {} }, 'list of components'],
      [{ type: 'stack', children: [null] }, 'component object'],
      [{ type: 'item', title: 'x', actions: 'b' }, 'at most 4 buttons'],
      [{ type: 'select', name: 's', label: 'S', options: [] }, '1 to 100 options'],
      [{ type: 'select', name: 's', label: 'S', options: [{ value: 'a', label: 'b', x: 1 }] }, 'an option is'],
      [{ type: 'input', name: 'has space', label: 'S' }, 'short simple name'],
      [{ type: 'tabs', items: [] }, '1 to 12 tabs'],
      [{ type: 'tabs', items: [{ label: 'a', action: 'b', href: 'x' }] }, 'a tab is'],
      [{ type: 'form', submit: { label: 'go' } }, 'must be an action'],
      [{ type: 'form', submit: 'go' }, 'submit is'],
      ['text', 'component object']
    ]
    for (const [tree, why] of bad) expect(() => check(tree, ctx), JSON.stringify(tree).slice(0, 80)).toThrow(why)
    expect(() => check({ type: 'image', src: 'thumb:' + H, alt: '' }, { ...ctx, thumbs: false })).toThrow('thumb: images')
    expect(() => check({ type: 'link', label: 'x', action: { open: H } }, { ...ctx, perms: new Set() })).toThrow('needs the "open" permission')
    expect(() => check({ type: 'link', label: 'x', action: { play: { h: H, i: 0 } } }, { ...ctx, perms: new Set(['open']) })).toThrow('needs the "player.control" permission')
    expect(() => check({ type: 'image', src: 'https://archive.org/x', alt: '' })).toThrow('declared hosts')
  })

  it('bounds size, count and depth', () => {
    let deep = { type: 'text', text: 'x' }
    for (let i = 0; i < VIEW_LIMITS.depth + 1; i++) deep = { type: 'stack', children: [deep] }
    expect(() => check(deep, ctx)).toThrow('nested deeper')
    const many = { type: 'stack', children: Array.from({ length: VIEW_LIMITS.nodes + 1 }, () => ({ type: 'empty', text: 'x' })) }
    expect(() => check(many, ctx)).toThrow('more than 2000 components')
    const big = { type: 'stack', children: Array.from({ length: 300 }, () => ({ type: 'text', text: 'x'.repeat(1900) })) }
    expect(() => check(big, ctx)).toThrow('larger than 512 KiB')
    const cyc = { type: 'stack', children: [] }
    cyc.children.push(cyc)
    expect(() => check(cyc, ctx)).toThrow('plain JSON')
  })
})

describe('plugin-view: render', () => {
  const setup = () => {
    const emitted = []
    const r = {
      h,
      icon: name => h('svg', { 'data-icon': name }),
      emit: (a, v) => emitted.push([a, v]),
      href: a => a.route != null ? '#/x/p/' + a.route : null,
      image: src => src.startsWith('thumb:') ? null : 'blob:' + src,
      label: 'Plug',
      idPrefix: 'pp'
    }
    return { r, emitted }
  }
  const all = (el, tag) => el.all().filter(e => e.tagName === tag.toUpperCase())

  it('a site\'s picture carries no cookies or referrer, and the page fills in its address', () => {
    const { r } = setup()
    r.image = src => src
    const el = render(check({ type: 'image', src: 'https://archive.org/i.png', alt: 'a' }, ctx), r)
    const img = el.all().find(e => e.tagName === 'IMG')
    expect(img.getAttribute('src')).toBe(null)
    expect(img.getAttribute('data-psrc')).toBe('https://archive.org/i.png')
    expect(img.getAttribute('crossorigin')).toBe('anonymous')
    expect(img.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(() => check({ type: 'image', src: 'https://archive.org:8443/i.png', alt: 'a' }, ctx)).toThrow('default port')
  })
  it('an item with an empty meta list shows no stray "0"', () => {
    const { r } = setup()
    const el = render(check({ type: 'item', title: 'Chapter 1', number: '1', meta: [] }), r)
    expect(el.textContent).toBe('1Chapter 1')
  })
  it('builds Mote elements, text as text, links for routes and events for the rest', () => {
    const { r, emitted } = setup()
    const tree = check({
      type: 'stack',
      children: [
        { type: 'heading', text: '<b>x</b>', count: 3 },
        { type: 'heading', text: 'Title', level: 1 },
        { type: 'text', text: 't', tone: 'dim', size: 'small', mono: true },
        { type: 'text', text: 'plain' },
        { type: 'back', label: 'back', action: { route: '' } },
        { type: 'detail', title: 'D', subtitle: 'S', lines: ['l'], image: 'https://archive.org/i', square: true, children: [{ type: 'button', label: 'go', action: 'go', icon: 'play', style: 'secondary', small: true, disabled: true }] },
        { type: 'detail', title: 'D2' },
        { type: 'shelf', title: 'S', count: 1, square: true, children: [{ type: 'tile', title: 'T', subtitle: 's', image: 'thumb:' + H, progress: 0.25, badge: 'b', action: { route: 'b/1' } }, { type: 'tile', title: 'U', image: 'https://archive.org/u', action: 'u' }, { type: 'tile', title: 'V' }] },
        { type: 'shelf', title: 'S2', children: [] },
        { type: 'list', title: 'L', children: [{ type: 'item', title: 'I', number: '1', current: true, progress: 2, meta: ['m'], subtitle: 's', action: 'pick', actions: [{ type: 'button', label: 'x', action: 'x' }] }, { type: 'item', title: 'J', icon: 'audio', image: 'https://archive.org/j' }, { type: 'item', title: 'K' }] },
        { type: 'list', children: [] },
        { type: 'link', label: 'lnk', action: { open: 'magnet:x' } },
        { type: 'chips', items: ['c'] },
        { type: 'notice', text: 'n' },
        { type: 'empty', text: 'e' },
        { type: 'meter', value: 1.5, label: 'm' },
        { type: 'image', src: 'https://archive.org/p', alt: 'pic', square: true },
        { type: 'tabs', items: [{ label: 'a', action: { route: '' }, current: true }, { label: 'b', action: 'b' }] },
        { type: 'row', children: [{ type: 'input', name: 'q', label: 'Q', value: 'v', kind: 'number', action: 'qq' }, { type: 'select', name: 's', label: 'S', options: [{ value: 'a', label: 'A' }], action: 'ss' }, { type: 'toggle', name: 't', label: 'T', action: 'tt' }] },
        { type: 'form', submit: { label: 'go', action: 'find' }, children: [{ type: 'input', name: 'q', label: 'Q', kind: 'search' }, { type: 'select', name: 's', label: 'S', value: 'a', options: [{ value: 'a', label: 'A' }] }, { type: 'toggle', name: 't', label: 'T', checked: true, hint: 'h' }, { type: 'input', name: 'n', label: 'N' }] }
      ]
    }, ctx)
    const el = render(tree, r)
    expect(el.attrs.class).toBe('pstack')
    expect(el.textContent).toContain('<b>x</b>') // text, never markup
    const links = all(el, 'a').map(a => a.attrs.href)
    expect(links).toEqual(['#/x/p/', '#/x/p/b/1', '#/x/p/'])
    const imgs = all(el, 'img')
    expect(imgs.every(i => i.attrs.referrerpolicy === 'no-referrer')).toBe(true)
    expect(imgs.map(i => i.attrs.src)).toContain('blob:https://archive.org/i')

    const buttons = all(el, 'button')
    buttons.find(b => b.textContent === 'U').dispatch('click')
    buttons.find(b => b.textContent === 'x').dispatch('click')
    buttons.find(b => b.textContent === 'lnk').dispatch('click')
    buttons.find(b => b.textContent === 'b').dispatch('click')
    expect(buttons.find(b => b.textContent === 'VV').attrs.disabled).toBe('')
    expect(emitted.map(e => e[0])).toEqual([{ event: 'u' }, { event: 'x' }, { open: 'magnet:x' }, { event: 'b' }])

    const [live, form] = el.elements.slice(-2)
    const [inp, sel, box] = live.all().filter(e => e.name)
    inp.value = '7'; inp.dispatch('change')
    sel.value = 'a'; sel.dispatch('change')
    box.checked = true; box.dispatch('change')
    expect(emitted.slice(-3).map(e => e[1])).toEqual([{ q: '7' }, { s: 'a' }, { t: true }])

    let prevented = false
    form.dispatch('submit', { preventDefault: () => { prevented = true } })
    expect(prevented).toBe(true)
    expect(emitted.at(-1)).toEqual([{ event: 'find' }, { q: '', s: 'a', t: true, n: '' }])
    expect(form.all().filter(e => e.tagName === 'LABEL').every(l => l.attrs.for == null || l.attrs.for.startsWith('pp-'))).toBe(true)
  })
})

describe('plugin-view: review fixes', () => {
  it('a component type must be one of the names itself, not something that turns into one', () => {
    expect(() => check({ type: ['text'], text: 'x' }, ctx)).toThrow('unknown component')
    expect(() => check({ type: 'toString' }, ctx)).toThrow('unknown component')
    expect(() => check({ type: 'constructor' }, ctx)).toThrow('unknown component')
  })
  it('route actions navigate, from a button, a form, an input, a select or a toggle; events still go to the plugin', () => {
    const emitted = []
    const went = []
    const r = { h, icon: () => h('svg', {}), emit: (a, v) => emitted.push([a, v]), go: l => went.push(l), href: a => a.route != null ? '#/x/p/' + a.route : null, image: () => null, label: 'P' }
    const tree = check({
      type: 'stack',
      children: [
        { type: 'button', label: 'b', action: { route: 'book/1' } },
        { type: 'button', label: 'e', action: 'ev' },
        { type: 'row', children: [{ type: 'input', name: 'q', label: 'Q', action: { route: 'q' } }, { type: 'select', name: 's', label: 'S', options: [{ value: 'a', label: 'A' }], action: { route: 's' } }, { type: 'toggle', name: 't', label: 'T', action: { route: 't' } }] },
        { type: 'form', submit: { label: 'go', action: { route: 'found' } }, children: [{ type: 'input', name: 'n', label: 'N' }] }
      ]
    }, ctx)
    const el = render(tree, r)
    const buttons = el.all().filter(e => e.tagName === 'BUTTON')
    buttons.find(b => b.textContent === 'b').dispatch('click')
    buttons.find(b => b.textContent === 'e').dispatch('click')
    const [row, form] = el.elements.slice(-2)
    for (const f of row.all().filter(e => e.name)) f.dispatch('change')
    form.dispatch('submit', { preventDefault: () => {} })
    expect(went).toEqual(['#/x/p/book/1', '#/x/p/q', '#/x/p/s', '#/x/p/t', '#/x/p/found'])
    expect(emitted).toEqual([[{ event: 'ev' }, undefined]])
  })
})
