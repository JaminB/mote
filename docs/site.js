// The documentation page: a thin shell. It fetches docs/nav.json and the Markdown files and draws them; every
// decision (the manifest, routes, links, search, building the elements) is in js/markdown.js and
// js/docsite.js, which are unit-tested. Nothing here sets innerHTML.
import { parse, titleOf, outline } from '../js/markdown.js'
import { parseNav, docRoute, docHref, neighbours, editUrl, repoUrl, toDom, searchIndex, searchDocs, headerOffset, INDEX } from '../js/docsite.js'

const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v)
    else if (v != null && v !== false) e.setAttribute(k, String(v))
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k)
  return e
}

// The shell's elements, found once: a document's headings get ids too, and none of them can be one of these
// (the shell's ids have capitals, which slug() never makes), but nothing here asks the document again anyway.
const el = Object.fromEntries(['dsArticle', 'dsMain', 'dsNav', 'dsToc', 'dsPager', 'dsEdit', 'dsMenu', 'dsSearch', 'dsForm',
  'dsQ', 'dsResults', 'dsCount', 'dsHits', 'dsSkip', 'dsTop'].map(id => [id, document.getElementById(id)]))
const { dsArticle: article, dsMain: main, dsMenu: menu, dsQ: q, dsResults: results } = el
const wide = matchMedia('(min-width: 1100px)')

// A heading reached by its anchor stops below the sticky header (docs.css: scroll-margin-top), however tall the
// header is: on a phone the search box wraps it onto a second row.
const headerHeight = () => document.documentElement.style.setProperty('--dtop-h', headerOffset(el.dsTop.getBoundingClientRect().height))
// without ResizeObserver the margin stays the fixed one in docs.css
if ('ResizeObserver' in window) {
  headerHeight()
  new ResizeObserver(headerHeight).observe(el.dsTop)
}

const docs = new Map() // page id -> { nodes, title }
let nav = null
let shown = null
let first = true

async function load (p) {
  if (docs.has(p.id)) return docs.get(p.id)
  const res = await fetch(p.file, { cache: 'no-cache' })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  const { nodes } = parse(await res.text())
  const d = { nodes, title: titleOf(nodes) || p.title }
  docs.set(p.id, d)
  return d
}

function drawNav () {
  el.dsNav.replaceChildren(...nav.sections.map(s => h('section', {},
    h('p', { class: 'dnav-h' }, s.title),
    h('ul', {}, s.pages.map(p => h('li', {}, h('a', { href: docHref(p.id), 'data-page': p.id }, p.title)))))))
}

function markCurrent (id) {
  for (const a of el.dsNav.querySelectorAll('a')) {
    if (a.dataset.page === id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current')
  }
}

// The outline: a plain list under a heading beside the text, a folded list above it on a narrower screen.
function drawToc (p, d) {
  const items = p && d ? outline(d.nodes) : []
  if (!items.length) return el.dsToc.replaceChildren()
  const list = h('ul', {}, items.map(x => h('li', { class: 'l' + x.level }, h('a', { href: docHref(p.id, x.id) }, x.text))))
  el.dsToc.replaceChildren(wide.matches
    ? h('div', { class: 'toc' }, h('p', { class: 'toc-h' }, 'on this page'), list)
    : h('details', { class: 'toc' }, h('summary', {}, 'on this page'), list))
}

function drawPage (p, d) {
  article.replaceChildren(...toDom(d.nodes, document, p.id))
  document.title = p.id === INDEX ? 'Mote docs' : `${d.title} · Mote docs`
  drawToc(p, d)
  const { prev, next } = neighbours(nav.pages, p.id)
  el.dsPager.replaceChildren(
    prev ? h('a', { class: 'prev', href: docHref(prev.id), rel: 'prev' }, h('span', { class: 'dir' }, 'previous'), h('span', { class: 't' }, prev.title)) : h('span'),
    next ? h('a', { class: 'next', href: docHref(next.id), rel: 'next' }, h('span', { class: 'dir' }, 'next'), h('span', { class: 't' }, next.title)) : h('span'))
  el.dsEdit.href = editUrl(p.file)
  el.dsEdit.parentElement.hidden = false
}

function drawMissing (asked) {
  shown = null
  document.title = 'Not found · Mote docs'
  article.replaceChildren(h('h1', {}, 'Not found'),
    h('p', {}, `There is no page called “${asked}”. These are the pages there are:`),
    h('ul', {}, nav.pages.map(p => h('li', {}, h('a', { href: docHref(p.id) }, p.title)))))
  drawToc(null)
  el.dsPager.replaceChildren()
  el.dsEdit.parentElement.hidden = true
  markCurrent(null)
}

function drawFailed (p) {
  shown = null
  article.replaceChildren(h('h1', {}, p.title),
    h('p', {}, 'This page could not be loaded. If you are offline, it opens here once you are back online. It also reads on GitHub: ',
      h('a', { class: 'ext', href: repoUrl('docs/' + p.file), target: '_blank', rel: 'noopener noreferrer' }, 'docs/' + p.file), '.'))
  drawToc(null)
}

function goToAnchor (anchor) {
  const t = anchor && [...article.querySelectorAll('[id]')].find(x => x.id === anchor)
  if (!t) return false
  t.setAttribute('tabindex', '-1')
  t.scrollIntoView({ block: 'start' })
  t.focus({ preventScroll: true })
  return true
}

async function route () {
  setMenu(false)
  hideResults()
  const r = docRoute(location.hash, nav.pages)
  if (!r.id) return drawMissing(r.asked)
  const p = nav.pages.find(x => x.id === r.id)
  markCurrent(p.id)
  if (shown !== p.id) {
    let d
    try { d = await load(p) } catch { return drawFailed(p) }
    if (docRoute(location.hash, nav.pages).id !== p.id) return // moved on while this one loaded
    drawPage(p, d)
    shown = p.id
    if (!r.anchor) {
      scrollTo(0, 0)
      if (!first) main.focus({ preventScroll: true })
    }
  }
  if (r.anchor && !goToAnchor(r.anchor) && !first) main.focus({ preventScroll: true })
  first = false
}
wide.addEventListener('change', () => { if (shown) drawToc(nav.pages.find(x => x.id === shown), docs.get(shown)) })

/* the page list on a narrow screen */
function setMenu (open) {
  // the list opens under the header, whose height depends on how the search box wrapped
  if (open) document.documentElement.style.setProperty('--dnav-top', Math.round(el.dsTop.getBoundingClientRect().bottom) + 'px')
  menu.setAttribute('aria-expanded', String(open))
  document.body.classList.toggle('navopen', open)
}
menu.addEventListener('click', () => {
  const open = menu.getAttribute('aria-expanded') !== 'true'
  setMenu(open)
  if (open) (el.dsNav.querySelector('a[aria-current]') || el.dsNav.querySelector('a'))?.focus()
})

/* search: every page is fetched once, the first time something is typed */
let index = null
async function ensureIndex () {
  if (index) return index
  const list = []
  for (const p of nav.pages) {
    try { list.push({ id: p.id, title: p.title, nodes: (await load(p)).nodes }) } catch { /* offline: search what loaded */ }
  }
  index = list.length === nav.pages.length ? searchIndex(list) : null
  return index || searchIndex(list)
}
function hideResults () { results.hidden = true }
async function runSearch () {
  const text = q.value
  if (!text.trim()) return hideResults()
  const hits = searchDocs(await ensureIndex(), text)
  if (q.value !== text) return
  el.dsCount.textContent = hits.length ? `${hits.length} ${hits.length === 1 ? 'section' : 'sections'}` : 'Nothing in the docs matches.'
  el.dsHits.replaceChildren(...hits.map(x => h('li', {}, h('a', { href: docHref(x.page, x.anchor) },
    h('span', { class: 'rt' }, x.heading ? `${x.title} · ${x.heading}` : x.title),
    h('span', { class: 'rs' }, x.snippet)))))
  results.hidden = false
}
q.addEventListener('input', runSearch)
q.addEventListener('focus', () => { if (q.value.trim()) runSearch() })
el.dsForm.addEventListener('submit', ev => {
  ev.preventDefault()
  const a = el.dsHits.querySelector('a')
  if (a && !results.hidden) location.hash = a.getAttribute('href')
})
el.dsSearch.addEventListener('keydown', ev => {
  const links = [...results.querySelectorAll('a')]
  const at = links.indexOf(document.activeElement)
  if (ev.key === 'Escape') { if (!results.hidden) { ev.preventDefault(); hideResults(); q.focus() } return }
  if (ev.key === 'ArrowDown' && links.length) { ev.preventDefault(); links[Math.min(at + 1, links.length - 1)].focus() }
  if (ev.key === 'ArrowUp' && links.length) { ev.preventDefault(); if (at <= 0) q.focus(); else links[at - 1].focus() }
})
el.dsSearch.addEventListener('focusout', ev => { if (!el.dsSearch.contains(ev.relatedTarget)) hideResults() })
addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && document.body.classList.contains('navopen')) { setMenu(false); menu.focus() }
  // "/" searches, as in the app
  if (ev.key === '/' && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) { ev.preventDefault(); q.focus(); q.select() }
})
el.dsSkip.addEventListener('click', ev => { ev.preventDefault(); main.focus() })

async function start () {
  try {
    const res = await fetch('nav.json', { cache: 'no-cache' })
    nav = parseNav(await res.json())
  } catch { nav = null }
  if (!nav) {
    article.replaceChildren(h('h1', {}, 'Mote docs'), h('p', {}, 'The list of pages could not be loaded. If you are offline, try again once you are back online.'))
    return
  }
  drawNav()
  addEventListener('hashchange', route)
  route()
}
start()
