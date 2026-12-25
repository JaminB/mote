// The documentation page: a thin shell. It fetches docs/nav.json and the Markdown files and draws them; every
// decision (the manifest, routes, links, search, building the elements) is in js/markdown.js and
// js/docsite.js, which are unit-tested. Nothing here sets innerHTML.
import { parse, titleOf, outline } from '../js/markdown.js'
import { parseNav, docRoute, docHref, neighbours, editUrl, toDom, searchIndex, searchDocs, INDEX } from '../js/docsite.js'

const $ = s => document.querySelector(s)
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v)
    else if (v != null && v !== false) e.setAttribute(k, String(v))
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k)
  return e
}

const article = $('#ds-article')
const main = $('#ds-main')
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
  $('#ds-nav').replaceChildren(...nav.sections.map(s => h('section', {},
    h('p', { class: 'dnav-h' }, s.title),
    h('ul', {}, s.pages.map(p => h('li', {}, h('a', { href: docHref(p.id), 'data-page': p.id }, p.title)))))))
}

function markCurrent (id) {
  for (const a of document.querySelectorAll('#ds-nav a')) {
    if (a.dataset.page === id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current')
  }
}

function drawPage (p, d) {
  article.replaceChildren(...toDom(d.nodes, document, p.id))
  document.title = p.id === INDEX ? 'Mote docs' : `${d.title} · Mote docs`
  const items = outline(d.nodes)
  const wide = matchMedia('(min-width: 1100px)').matches
  $('#ds-toc').replaceChildren(...(items.length
    ? [h('details', { class: 'toc', open: wide || null },
        h('summary', {}, 'on this page'),
        h('ul', {}, items.map(x => h('li', { class: 'l' + x.level }, h('a', { href: docHref(p.id, x.id) }, x.text)))))]
    : []))
  const { prev, next } = neighbours(nav.pages, p.id)
  $('#ds-pager').replaceChildren(
    prev ? h('a', { class: 'prev', href: docHref(prev.id), rel: 'prev' }, h('span', { class: 'dir' }, 'previous'), h('span', { class: 't' }, prev.title)) : h('span'),
    next ? h('a', { class: 'next', href: docHref(next.id), rel: 'next' }, h('span', { class: 'dir' }, 'next'), h('span', { class: 't' }, next.title)) : h('span'))
  const edit = $('#ds-edit')
  edit.href = editUrl(p.file)
  edit.parentElement.hidden = false
}

function drawMissing (asked) {
  shown = null
  document.title = 'Not found · Mote docs'
  article.replaceChildren(h('h1', {}, 'Not found'),
    h('p', {}, `There is no page called “${asked}”. These are the pages there are:`),
    h('ul', {}, nav.pages.map(p => h('li', {}, h('a', { href: docHref(p.id) }, p.title)))))
  $('#ds-toc').replaceChildren()
  $('#ds-pager').replaceChildren()
  $('#ds-edit').parentElement.hidden = true
  markCurrent(null)
}

function drawFailed (p) {
  shown = null
  article.replaceChildren(h('h1', {}, p.title),
    h('p', {}, 'This page could not be loaded. If you are offline, it opens here once you are back online. It also reads on GitHub: ',
      h('a', { class: 'ext', href: 'https://github.com/JaminB/mote/blob/main/docs/' + p.file, target: '_blank', rel: 'noopener noreferrer' }, 'docs/' + p.file), '.'))
}

function goToAnchor (anchor) {
  const t = anchor && document.getElementById(anchor)
  if (!t || !article.contains(t)) return false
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

/* the page list on a narrow screen */
const menu = $('#ds-menu')
function setMenu (open) {
  // the list opens under the header, whose height depends on how the search box wrapped
  if (open) document.documentElement.style.setProperty('--dnav-top', Math.round($('.dtop').getBoundingClientRect().bottom) + 'px')
  menu.setAttribute('aria-expanded', String(open))
  document.body.classList.toggle('navopen', open)
}
menu.addEventListener('click', () => {
  const open = menu.getAttribute('aria-expanded') !== 'true'
  setMenu(open)
  if (open) ($('#ds-nav a[aria-current]') || $('#ds-nav a'))?.focus()
})

/* search: every page is fetched once, the first time something is typed */
const q = $('#ds-q')
const results = $('#ds-results')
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
  $('#ds-count').textContent = hits.length ? `${hits.length} ${hits.length === 1 ? 'section' : 'sections'}` : 'Nothing in the docs matches.'
  $('#ds-hits').replaceChildren(...hits.map(x => h('li', {}, h('a', { href: docHref(x.page, x.anchor) },
    h('span', { class: 'rt' }, x.heading ? `${x.title} · ${x.heading}` : x.title),
    h('span', { class: 'rs' }, x.snippet)))))
  results.hidden = false
}
q.addEventListener('input', runSearch)
q.addEventListener('focus', () => { if (q.value.trim()) runSearch() })
$('#ds-form').addEventListener('submit', ev => {
  ev.preventDefault()
  const a = $('#ds-hits a')
  if (a && !results.hidden) location.hash = a.getAttribute('href')
})
$('#ds-search').addEventListener('keydown', ev => {
  const links = [...results.querySelectorAll('a')]
  const at = links.indexOf(document.activeElement)
  if (ev.key === 'Escape') { if (!results.hidden) { ev.preventDefault(); hideResults(); q.focus() } return }
  if (ev.key === 'ArrowDown' && links.length) { ev.preventDefault(); links[Math.min(at + 1, links.length - 1)].focus() }
  if (ev.key === 'ArrowUp' && links.length) { ev.preventDefault(); if (at <= 0) q.focus(); else links[at - 1].focus() }
})
$('#ds-search').addEventListener('focusout', ev => { if (!$('#ds-search').contains(ev.relatedTarget)) hideResults() })
addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && document.body.classList.contains('navopen')) { setMenu(false); menu.focus() }
  // "/" searches, as in the app
  if (ev.key === '/' && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) { ev.preventDefault(); q.focus(); q.select() }
})
$('#ds-skip').addEventListener('click', ev => { ev.preventDefault(); main.focus() })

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
