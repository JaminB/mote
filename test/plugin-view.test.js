import { describe, it, expect } from 'vitest'
import { check, render, redraw, VIEW_LIMITS, COMPONENTS } from '../js/plugin-view.js'
import { h, doc } from './fakedom.js'

const settled = () => new Promise(resolve => setTimeout(resolve, 0)) // a field's change is told after the event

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

  it('a net action: only for a plugin that may fetch from a network, on a tile, an item or a button, with the handle of a file or folder', () => {
    const nets = { ...ctx, nets: true }; const F = 'nf_' + 'x'.repeat(22); const D = 'nd_' + 'x'.repeat(22)
    const no = (tree, c, why) => expect(() => check(tree, c), JSON.stringify(tree)).toThrow(why)
    expect(check({ type: 'button', label: 'x', action: { net: F } }, nets).action).toEqual({ net: F })
    expect(check({ type: 'shelf', title: 's', children: [{ type: 'tile', title: 't', action: { net: D } }] }, nets).children[0].action).toEqual({ net: D })
    expect(check({ type: 'list', children: [{ type: 'item', title: 't', action: { net: F } }] }, nets).children[0].action).toEqual({ net: F })
    no({ type: 'button', label: 'x', action: { net: F } }, ctx, 'needs a network')
    no({ type: 'link', label: 'x', action: { net: F } }, nets, 'on a tile, an item or a button')
    no({ type: 'input', name: 'n', label: 'x', action: { net: F } }, nets, 'on a tile, an item or a button')
    for (const net of ['np_' + 'x'.repeat(22), 'ns_' + 'x'.repeat(22), 'nf_x', '', 5, { file: F }]) no({ type: 'button', label: 'x', action: { net } }, nets, 'the handle of a file or folder')
    for (const more of [{ open: 'magnet:?xt=urn:btih:' + H }, { at: 1 }]) no({ type: 'button', label: 'x', action: { net: F, ...more } }, nets, 'the handle of a file or folder')
    no({ type: 'button', label: 'x', action: { net: F, event: 'x' } }, nets, 'only event and value')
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
  it('builds Mote elements, text as text, links for routes and events for the rest', async () => {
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

    doc(el)
    const [live, form] = el.elements.slice(-2)
    const [inp, sel, box] = live.all().filter(e => e.name)
    inp.value = '7'; inp.dispatch('change')
    sel.value = 'a'; sel.dispatch('change')
    box.checked = true; box.dispatch('change')
    await settled()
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
  it('route actions navigate, from a button, a form, an input, a select or a toggle; events still go to the plugin', async () => {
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
    doc(el)
    const [row, form] = el.elements.slice(-2)
    for (const f of row.all().filter(e => e.name)) f.dispatch('change')
    await settled()
    form.dispatch('submit', { preventDefault: () => {} })
    expect(went).toEqual(['#/x/p/book/1', '#/x/p/q', '#/x/p/s', '#/x/p/t', '#/x/p/found'])
    expect(emitted).toEqual([[{ event: 'ev' }, undefined]])
  })
})

describe('plugin-view: what Mote\'s own shelves may name', () => {
  const all = (el, tag) => el.all().filter(e => e.tagName === tag.toUpperCase())
  const own = { ...ctx, own: true }
  const look = (tree, poster = id => 'https://images.example/' + id) => render(check(tree, own), { h, icon: () => null, emit: () => {}, href: a => a.route != null ? '#' + a.route : null, image: () => null, poster, label: 'P' })
  it('a poster by its IMDb id: over the title, gone when it does not load, only the title while lookups are off', () => {
    const tile = { type: 'tile', title: 'Low Tide', portrait: true, image: 'poster:tt0000001', action: { route: 'a' } }
    const el = look(tile)
    const [img] = all(el, 'img')
    expect(img.attrs.src).toBe('https://images.example/tt0000001')
    expect(img.attrs.crossorigin).toBe(undefined)
    expect(el.attrs.class).toBe('tile pt')
    expect(el.textContent).toBe('Low TideLow Tide')
    img.dispatch('error', { target: img })
    expect(img.hidden).toBe(true)
    expect(all(look(tile, () => null), 'img')).toHaveLength(0)
    for (const image of ['poster:tt1', 'poster:https://x.example/', 'poster:']) expect(() => check({ ...tile, image }, own)).toThrow('poster: images are for')
    expect(() => check(tile, ctx)).toThrow('poster: images are for')
  })
  it('links out: https, to the declared hosts and Creative Commons', () => {
    const link = page => ({ type: 'link', label: 'its page', action: { page } })
    const [a] = all(look({ type: 'stack', children: [link('https://archive.org/details/x')] }), 'a')
    expect(a.attrs).toMatchObject({ href: 'https://archive.org/details/x', target: '_blank', rel: 'noopener noreferrer' })
    expect(check(link('https://creativecommons.org/licenses/by/3.0/'), own).action.page).toMatch('creativecommons')
    for (const u of ['http://archive.org/', 'https://a:b@archive.org/', 'https://archive.org:8443/', 'https://elsewhere.example/', 'javascript:alert(1)']) expect(() => check(link(u), own), u).toThrow('links out are for')
    expect(() => check(link('nothing'), own)).toThrow('page must be an https address')
    expect(() => check(link('https://archive.org/'), ctx)).toThrow('links out are for')
    expect(() => check({ type: 'link', label: 'x', action: { page: 'https://archive.org/', value: 1 } }, own)).toThrow('links out are for')
  })
  it('words of a search in an address, and a field with its button in one row', () => {
    const tree = { type: 'stack', children: [{ type: 'back', label: 'search', action: { route: '', q: 'low tide' } }, { type: 'form', inline: true, about: 'Searches Demo.', submit: { label: 'search', action: 'search' }, children: [{ type: 'input', name: 'q', label: 'search demo', kind: 'search', value: 'low tide' }] }] }
    const el = render(check(tree, own), { h, icon: () => null, emit: () => {}, href: a => '#' + a.route + '?' + a.q, image: () => null, poster: () => null, label: 'P' })
    expect(all(el, 'a')[0].attrs.href).toBe('#?low tide')
    expect(all(el, 'form')[0].attrs.class).toBe('pform inline')
    expect(el.textContent).toContain('Searches Demo.')
    expect(() => check({ type: 'back', label: 'x', action: { route: '', q: 'a' } }, ctx)).toThrow('route must be')
    for (const q of [5, 'x'.repeat(201)]) expect(() => check({ type: 'back', label: 'x', action: { route: '', q } }, own)).toThrow('route must be')
  })
  it('a shelf still being read shows empty tiles and says so; a line under its heading', () => {
    const el = look({ type: 'shelf', title: 'Films', about: 'Free to share.', portrait: true, waiting: 'asking Demo…' })
    const blank = el.all().filter(e => /\bblank\b/.test(e.attrs.class || ''))
    expect(blank).toHaveLength(6)
    expect(blank.every(e => e.attrs['aria-hidden'] === 'true' && !e.textContent)).toBe(true)
    expect(el.textContent).toBe('FilmsFree to share.asking Demo…')
    expect(look({ type: 'shelf', title: 'Films', children: [] }).all().some(e => /blank/.test(e.attrs.class || ''))).toBe(false)
  })
  it('a portrait detail', () => {
    const el = look({ type: 'detail', title: 'D', portrait: true, children: [{ type: 'text', text: 'Two people are sharing this.' }] })
    expect(el.attrs.class).toBe('detail pt')
    expect(el.textContent).toContain('Two people')
  })
})

describe('plugin-view: drawing a screen again', () => {
  const FORM = {
    type: 'stack',
    children: [
      { type: 'form', submit: { label: 'go', action: 'go' }, children: [{ type: 'input', name: 'q', label: 'Q', value: 'pre' }, { type: 'select', name: 'l', label: 'L', value: 'en', options: [{ value: 'en', label: 'en' }, { value: 'fr', label: 'fr' }] }, { type: 'toggle', name: 'hi', label: 'hi' }] },
      { type: 'input', name: 'live', label: 'live', action: 'typed' },
      { type: 'button', label: 'use', action: { event: 'use', value: 1 } },
      { type: 'button', label: 'use', action: { event: 'use', value: 2 } }
    ]
  }
  const setup = () => {
    const root = h('div')
    const page = doc(root)
    const sent = []
    const draw = (tree = FORM) => redraw(root, () => root.replaceChildren(render(check(tree, ctx), { h, icon: () => null, href: () => null, image: () => null, label: 'P', emit: (a, v) => sent.push([a.event, v ?? a.value]) })))
    draw()
    const f = name => root.all().find(e => e.name === name)
    const uses = () => root.all().filter(e => e.tagName === 'BUTTON' && e.textContent === 'use')
    const submit = () => root.querySelector('form').dispatch('submit', { preventDefault () {} })
    return { root, page, sent, draw, f, uses, submit }
  }

  it('a field taken off the page says nothing: that is no press', async () => {
    const { draw, f, sent, root } = setup()
    const old = f('live')
    // Chrome fires change on an edited, focused field as it is removed
    old.value = 'abc'
    old.dispatch('change')
    draw()
    await settled()
    expect(sent).toEqual([])
    f('live').value = 'abcd'
    f('live').dispatch('change')
    root.remove() // the dialog closed
    await settled()
    expect(sent).toEqual([])
  })
  it('a change by the user still goes to the plugin', async () => {
    const { f, sent } = setup()
    f('live').value = 'abc'
    f('live').dispatch('change')
    await settled()
    expect(sent).toEqual([['typed', { live: 'abc' }]])
  })
  it('text put back tells the plugin once the user leaves it, since the browser no longer sees a change', async () => {
    const { page, draw, f, sent, uses } = setup()
    f('live').focus()
    f('live').value = 'abc'
    draw()
    f('live').dispatch('blur') // another window came to the front: the field still has focus
    await settled()
    expect(sent).toEqual([])
    uses()[0].focus()
    f('live').dispatch('blur')
    f('live').dispatch('blur')
    await settled()
    expect(page.activeElement).toBe(uses()[0])
    expect(sent).toEqual([['typed', { live: 'abc' }]])
  })
  it('keeps every field the user changed, not only text, over any number of redraws', () => {
    const { draw, f } = setup()
    f('q').value = 'abc'
    f('l').value = 'fr'
    f('hi').checked = true
    draw(); draw()
    expect([f('q').value, f('l').value, f('hi').checked, f('live').value]).toEqual(['abc', 'fr', true, ''])
  })
  it('takes the plugin\'s values for what was sent, and keeps what was typed since', () => {
    const { draw, f, submit, sent } = setup()
    f('q').value = 'abc'
    f('l').value = 'fr'
    submit()
    expect(sent).toEqual([['go', { q: 'abc', l: 'fr', hi: false }]])
    f('q').value = 'abcxyz' // while the plugin is still answering
    draw()
    expect([f('q').value, f('l').value]).toEqual(['abcxyz', 'en'])
    draw()
    expect(f('q').value).toBe('abcxyz')
  })
  it('leaves out a choice that is no longer offered, and a field that is gone or another kind', () => {
    const { draw, f } = setup()
    f('l').value = 'fr'
    f('q').value = 'abc'
    f('hi').checked = true
    draw({ type: 'form', submit: { label: 'go', action: 'go' }, children: [{ type: 'select', name: 'l', label: 'L', options: [{ value: 'de', label: 'de' }] }, { type: 'input', name: 'hi', label: 'hi', value: 'x' }] })
    expect([f('l').value, f('hi').value, f('q')]).toEqual(['de', 'x', undefined])
  })
  it('gives focus back to the same field, with the caret, and to the same button', () => {
    const { page, draw, f, uses } = setup()
    f('q').focus()
    f('q').setSelectionRange(1, 2)
    expect(draw()).toBe(true)
    expect(page.activeElement).toBe(f('q'))
    expect([f('q').selectionStart, f('q').selectionEnd]).toEqual([1, 2])
    uses()[1].focus()
    // a new row above it: the same label, but not the same button
    expect(draw({ type: 'stack', children: [{ type: 'button', label: 'use', action: { event: 'use', value: 9 } }, ...FORM.children] })).toBe(true)
    expect(page.activeElement).toBe(uses()[2])
  })
  it('says when focus was inside but has nowhere to go, or was not inside', () => {
    const { page, draw, uses } = setup()
    expect(draw()).toBe(null)
    uses()[0].focus()
    expect(draw({ type: 'text', text: 'x' })).toBe(false)
    page.activeElement = null
    draw()
    uses()[0].focus()
    expect(draw({ type: 'button', label: 'use', action: { event: 'use', value: 1 }, disabled: true })).toBe(false)
  })
  // things of 50 px, one under the other, in a box of 200 px; what scrolls is the dialog, or the page
  const laidOut = (inDialog, pageAt = 0, height = 200) => {
    const root = h('div')
    const box = h('div', {}, root)
    const page = doc(box)
    Object.assign(page.documentElement, { scrollTop: pageAt })
    const el = inDialog ? box : page.documentElement
    el.scrollTop = 0
    page.defaultView = { innerHeight: height, getComputedStyle: e => ({ overflowY: inDialog && e === box ? 'auto' : 'visible' }) }
    page.scrollingElement = page.documentElement
    for (const e of [root, box]) Object.defineProperty(e, 'parentElement', { get () { return e.parent } })
    box.getBoundingClientRect = () => ({ top: 0, bottom: height })
    // 'a': a button, '*a': a toggle with an action, '"a': a text, 'a+': a row of a list with two buttons
    const node = n => n[0] === '*' ? { type: 'toggle', name: n.slice(1), label: n.slice(1), action: { event: n.slice(1) } } : n[0] === '"' ? { type: 'text', text: n.slice(1) } : n[1] === '+' ? { type: 'item', title: n[0], action: { event: 'open', value: n }, actions: [{ type: 'button', label: 'play', action: { event: 'play', value: n } }] } : { type: 'button', label: n, action: { event: n } }
    const things = () => root.elements[0].elements
    const draw = names => redraw(root, () => {
      root.replaceChildren(render(check({ type: 'stack', children: names.map(node) }, ctx), { h, icon: () => null, href: () => null, image: () => null, label: 'P', emit () {} }))
      things().forEach((e, i) => { for (const x of [e, ...e.all()]) x.getBoundingClientRect = () => ({ top: i * 50 - el.scrollTop, bottom: i * 50 - el.scrollTop + 50 }) })
    })
    const thing = name => things().find(e => e.textContent.startsWith(name.replace(/["+*]/, '')))
    const press = name => { const b = thing(name); b.dispatch('click', { currentTarget: b }) }
    return { el, page: page.documentElement, draw, thing, press, top: name => thing(name).getBoundingClientRect().top }
  }
  const ROWS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
  const LIST = ROWS.map(n => n + '+')

  it('what the user looks at stays where it was when something comes or goes above it, in a dialog and on the page', () => {
    for (const inDialog of [true, false]) {
      const { el, draw, top } = laidOut(inDialog)
      draw(ROWS)
      el.scrollTop = 120
      draw(['new', 'too', ...ROWS])
      expect([el.scrollTop, top('d')]).toEqual([220, 30])
      draw(ROWS.slice(1))
      expect([el.scrollTop, top('d')]).toEqual([70, 30])
    }
  })
  it('at the very top nothing is held: news there is seen', () => {
    const { el, draw } = laidOut(true)
    draw(ROWS)
    draw(['new', ...ROWS])
    expect(el.scrollTop).toBe(0)
  })
  it('what comes in above a pressed button, in sight, does not take the reader past it', () => {
    const { el, draw, thing } = laidOut(true)
    const end = ['more', 'x', 'y', 'z', 'v', 'w']
    draw(['"one', '"two', '"three', ...end])
    el.scrollTop = 60
    thing('more').focus()
    draw(['"one', '"two', '"three', '"four', '"five', '"six', '"seven', ...end])
    expect(el.scrollTop).toBe(60)
    draw(['"one', '"two', '"three', '"four', '"five', '"six', '"seven', '"eight', ...end.slice(1)]) // and it is gone
    expect(el.scrollTop).toBe(60)
  })
  it('the same when the pressed button is all there is in sight', () => {
    const { el, draw } = laidOut(true)
    const gap = ['g', 'g', 'g', 'g'] // drawn more than once: never held
    draw(['"one', 'more', ...gap])
    el.scrollTop = 55
    draw(['"one', '"two', '"three', 'more', ...gap])
    expect(el.scrollTop).toBe(55)
    el.scrollTop = 155
    draw(['new', '"one', '"two', '"three', 'more', ...gap]) // above both: held
    expect(el.scrollTop).toBe(205)
  })
  it('what a press brings comes in under the reader: nothing is scrolled while what stood above the button stays', () => {
    const under = ['made', 'by', 'x']
    for (const gone of [true, false]) {
      const { el, draw, press } = laidOut(true)
      draw(['"one', '"two', 'more', ...under])
      el.scrollTop = 100 // the button is the first in sight, "two" just above it
      press('more')
      draw(['"one', '"two', ...(gone ? [] : ['more']), '"looking', ...under])
      expect(el.scrollTop).toBe(100)
      draw(['"one', '"two', '"three', '"four', '"five', '"six', ...(gone ? [] : ['more']), ...under]) // the rest of the same press
      expect(el.scrollTop).toBe(100)
    }
  })
  it('the same for a field with an action of its own', async () => {
    const { el, draw, thing } = laidOut(true, 0, 500)
    const under = 'abcdefgh'.split('')
    draw(['"1', '"2', '*more', ...under]) // not the texts of the test above, whose press is not over yet
    el.scrollTop = 100
    thing('*more').all().find(e => e.name === 'more').dispatch('change')
    await settled()
    draw(['"1', '"2', '*more', '"3', '"4', '"5', '"6', ...under])
    expect(el.scrollTop).toBe(100)
  })
  it('a press is over after a while, with the next one, and where the reader has gone on', () => {
    const now = Date.now
    const rows = n => ['"one', '"two', ...Array.from({ length: n }, (_, i) => '"n' + i), ...'abcdefgh']
    const start = () => { const l = laidOut(true); l.draw(['"one', '"two', 'more', ...'abcdefgh']); l.el.scrollTop = 100; l.press('more'); return l }
    try {
      const old = start()
      Date.now = () => now() + 60000
      old.draw(rows(4))
      expect(old.el.scrollTop).toBe(250) // three more above what is in sight
    } finally { Date.now = now }
    const next = start()
    next.press('a')
    next.draw(['new', '"one', '"two', 'more', ...'abcdefgh'])
    expect(next.el.scrollTop).toBe(150)
    const on = start()
    on.draw(rows(1))
    on.el.scrollTop = 300 // read on
    on.draw(rows(3))
    expect(on.el.scrollTop).toBe(400)
  })
  it('two that happen to go the same way decide nothing among many', () => {
    const { el, draw } = laidOut(true, 0, 400)
    draw(LIST)
    el.scrollTop = 20
    draw([...'bcfhaegd'].map(n => n + '+')) // the first and one other went 4 down, no way was taken by more than two, one stayed
    expect(el.scrollTop).toBe(20)
  })
  it('a row that changes its place takes nobody with it', () => {
    const { el, draw, thing } = laidOut(true)
    draw(LIST)
    el.scrollTop = 120 // the third is the first in sight
    thing('d').querySelector('button').focus()
    const without = n => LIST.filter(x => x !== n)
    draw(['d+', ...without('d+')])
    expect(el.scrollTop).toBe(170) // the row above and the first in sight went down by one
    draw(LIST)
    expect(el.scrollTop).toBe(120)
    draw([...without('c+'), 'c+'])
    expect(el.scrollTop).toBe(70)
  })
  it('never holds one of two alike; with nothing left the page stays', () => {
    const { el, draw, top } = laidOut(true)
    draw(['a', 'b', 'c', 'd', 'e', 'f'])
    el.scrollTop = 100
    draw(['c', 'n', 'a', 'b', 'c', 'n', 'd', 'e', 'f'])
    expect(top('d')).toBe(50)
    const at = el.scrollTop
    draw(['p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x'])
    expect(el.scrollTop).toBe(at)
  })
  it('a sheet too short to scroll does not scroll the page behind it', () => {
    const { page, draw } = laidOut(true, 900)
    draw(['b'])
    draw(['"new', '"too', 'b'])
    expect(page.scrollTop).toBe(900)
  })
})
