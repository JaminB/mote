// Small DOM helpers. Everything user/torrent-supplied goes through textContent (never innerHTML).

export const $ = (s, r = document) => r.querySelector(s)

export function h (tag, props, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue
    if (k === 'class') el.className = v
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v)
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'data') Object.assign(el.dataset, v)
    else if (v === true) el.setAttribute(k, '')
    else el.setAttribute(k, v)
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)))
  }
  return el
}

const PATHS = {
  play: 'M8 5v14l11-7z',
  pause: 'M6 5h4v14H6zM14 5h4v14h-4z',
  prev: 'M6 6h2v12H6zM9.5 12 18 18V6z',
  next: 'M16 6h2v12h-2zM6 18l8.5-6L6 6z',
  download: 'M12 3v10.2l3.6-3.6L17 11l-5 5-5-5 1.4-1.4 3.6 3.6V3zM5 19h14v2H5z',
  share: 'M18 16a3 3 0 0 0-2.4 1.2l-6.5-3.3a3 3 0 0 0 0-1.8l6.5-3.3A3 3 0 1 0 15 7.3L8.6 10.6a3 3 0 1 0 0 2.8L15 16.7a3 3 0 1 0 3-.7z',
  close: 'M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12 19 17.6 17.6 19 12 13.4 6.4 19 5 17.6 10.6 12 5 6.4z',
  video: 'M4 6h10a2 2 0 0 1 2 2v2l4-2.5v9L16 14v2a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z',
  audio: 'M9 3v11.6A3.5 3.5 0 1 0 11 18V8h6V3z',
  image: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm2 11h12l-4-5-3 4-2-2z',
  file: 'M6 2h8l6 6v14H6zM13 3.5V9h5.5z',
  folder: 'M3 5h7l2 2h9v12H3z',
  back: 'M15 5 8 12l7 7-1.4 1.4L5.2 12l8.4-8.4z',
  trash: 'M9 3h6l1 2h4v2H4V5h4zM6 9h12l-1 12H7z',
  link: 'M10.6 13.4a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 1.4 1.4 1-1a2 2 0 1 1 2.9 2.9l-3 3a2 2 0 0 1-2.9 0zM13.4 10.6a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1-1.4-1.4-1 1a2 2 0 1 1-2.9-2.9l3-3a2 2 0 0 1 2.9 0z',
  text: 'M5 4h14v3h-1V6h-5v12h2v1H9v-1h2V6H6v1H5z',
  series: 'M3 6h18v12H3zM8 21h8v-1.5H8z',
  disc: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 7a3 3 0 1 1 0 6 3 3 0 0 1 0-6z',
  plug: 'M7 2h2v5h6V2h2v5h1v6a5 5 0 0 1-4 4.9V22h-2v-4.1A5 5 0 0 1 6 13V7h1z'
}
export function icon (name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'i')
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  p.setAttribute('d', PATHS[name] || PATHS.file)
  s.append(p)
  return s
}

export const fmtBytes = (n) => {
  if (!n) return '0 B'
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)))
  const v = n / 1024 ** i
  return (v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)) + ' ' + u[i]
}
export const fmtSpeed = n => fmtBytes(n) + '/s'
export function fmtTime (s) {
  if (!isFinite(s) || s < 0) return '0:00'
  s = Math.floor(s)
  const hh = Math.floor(s / 3600); const mm = Math.floor((s % 3600) / 60); const ss = s % 60
  return (hh ? hh + ':' + String(mm).padStart(2, '0') : mm) + ':' + String(ss).padStart(2, '0')
}

// deterministic gradient per infohash so every torrent gets its own colour
export function gradientFor (seed) {
  let n = 0
  for (let i = 0; i < Math.min(seed.length, 12); i++) n = (n * 31 + seed.charCodeAt(i)) >>> 0
  const a = n % 360; const b = (a + 40 + (n >> 8) % 80) % 360
  return `linear-gradient(135deg, hsl(${a} 55% 38%), hsl(${b} 60% 22%))`
}

export function toast (msg, kind = '') {
  const t = h('div', { class: 'toast ' + kind }, msg)
  document.getElementById('toasts').append(t)
  setTimeout(() => t.remove(), kind === 'bad' ? 7000 : 3800)
}

export function modal (...content) {
  const m = document.getElementById('modal')
  const close = () => { m.hidden = true; m.replaceChildren() }
  m.replaceChildren(h('div', { class: 'dlg', onclick: e => e.stopPropagation() }, ...content))
  m.onclick = close
  m.hidden = false
  return close
}
