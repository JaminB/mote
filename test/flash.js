// Counts a picture's flashes as WCAG 2.3.1 does, on a stand-in canvas: a grid of points that knows what the pictures use. Words
// are filled as whole blocks, which is more than any letters cover.
import { calm, newCalm } from '../js/spectrum.js'

const CELL = [16, 2]; const [X, Y] = CELL // px between points: a mark of 2 px is still met
const lin = Array.from({ length: 256 }, (_, v) => v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)

/** A stand-in cover: at(x, y) -> [r, g, b] for a place in it. */
export const cover = (at, width = 64, height = width) => ({ width, height, at })

const STATE = ['fillStyle', 'strokeStyle', 'lineWidth', 'globalAlpha', 'globalCompositeOperation', 'font']
export function gridCanvas (w, h, [X, Y] = CELL) {
  const cols = Math.ceil(w / X); const rows = Math.ceil(h / Y)
  const rgb = new Float32Array(cols * rows * 3)
  const hex = color => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16))
  let path = []; let clip = null; const kept = []
  const put = (r, c, to, k) => {
    if (clip && !clip[r * cols + c]) return
    for (let n = 0, at = (r * cols + c) * 3; n < 3; n++) rgb[at + n] += (to[n] - rgb[at + n]) * k
  }
  const box = (x, y, dx, dy, see) => {
    for (let r = Math.max(0, Math.ceil(y / Y)); r < rows && r * Y < y + dy; r++) for (let c = Math.max(0, Math.ceil(x / X)); c < cols && c * X < x + dx; c++) see(r, c)
  }
  // the grid points inside the lines, by where each row crosses them
  const inside = (lines, see) => {
    const cross = new Map()
    for (const pts of lines) {
      for (let n = 0; n < pts.length; n++) {
        const [x1, y1] = pts[n]; const [x2, y2] = pts[(n + 1) % pts.length]
        for (let r = Math.max(0, Math.ceil(Math.min(y1, y2) / Y)); r < rows && r * Y < Math.max(y1, y2); r++) {
          if (!cross.has(r)) cross.set(r, [])
          cross.get(r).push(x1 + (x2 - x1) * (r * Y - y1) / (y2 - y1))
        }
      }
    }
    for (const [r, at] of cross) {
      at.sort((a, b) => a - b)
      for (let n = 0; n + 1 < at.length; n += 2) for (let c = Math.max(0, Math.ceil(at[n] / X)); c < cols && c * X < at[n + 1]; c++) see(r, c)
    }
  }
  return {
    cols,
    rows,
    rgb,
    calls: [],
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    globalCompositeOperation: 'source-over',
    save () { kept.push([clip, ...STATE.map(k => this[k])]) },
    restore () { const [was, ...rest] = kept.pop(); clip = was; rest.forEach((v, n) => { this[STATE[n]] = v }) },
    fillRect (x, y, dx, dy) {
      this.calls.push([x, y, dx, dy, this.globalAlpha])
      const to = hex(this.fillStyle); const k = this.globalAlpha
      box(x, y, dx, dy, (r, c) => put(r, c, to, k))
    },
    size () { return +/([\d.]+)px/.exec(this.font)[1] },
    measureText (text) { return { width: text.length * this.size() * 0.5 } },
    words: null, // []: each line of words, its colour and every colour it is written over
    fillText (text, x, y) {
      if (this.words) {
        const under = new Set()
        box(x, y - this.size() * 0.75, this.measureText(text).width, this.size() * 0.75, (r, c) => under.add('#' + [0, 1, 2].map(n => Math.round(rgb[(r * cols + c) * 3 + n]).toString(16).padStart(2, '0')).join('')))
        this.words.push({ text, color: this.fillStyle, under: [...under] })
      }
      this.fillRect(x, y - this.size() * 0.75, this.measureText(text).width, this.size() * 0.75)
    },
    beginPath () { path = [] },
    closePath () {},
    moveTo (x, y) { this.calls.push([x, y]); path.push([[x, y]]) },
    lineTo (x, y) { this.calls.push([x, y]); path.at(-1).push([x, y]) },
    quadraticCurveTo (a, b, x, y) {
      this.calls.push([a, b, x, y])
      const line = path.at(-1); const [x0, y0] = line.at(-1)
      for (let n = 1; n <= 4; n++) { const k = n / 4; const m = 1 - k; line.push([m * m * x0 + 2 * m * k * a + k * k * x, m * m * y0 + 2 * m * k * b + k * k * y]) }
    },
    arc (x, y, r) {
      this.calls.push([x, y, r])
      path.push(Object.assign(Array.from({ length: 64 }, (_, n) => [x + r * Math.cos(n / 32 * Math.PI), y + r * Math.sin(n / 32 * Math.PI)]), { ring: [x, y, r] }))
    },
    fill () { const to = hex(this.fillStyle); const k = this.globalAlpha; inside(path, (r, c) => put(r, c, to, k)) },
    clip () { const on = new Uint8Array(cols * rows); const was = clip; inside(path, (r, c) => { on[r * cols + c] = !was || was[r * cols + c] }); clip = on },
    // rings only
    stroke () {
      const to = hex(this.strokeStyle); const thick = this.lineWidth / 2
      for (const { ring: [x, y, r] } of path) {
        const [far, near] = [r + thick, Math.max(0, r - thick)]
        for (let q = Math.max(0, Math.ceil((y - far) / Y)); q < rows && q * Y <= y + far; q++) {
          const d = (q * Y - y) ** 2; const out = Math.sqrt(far * far - d); const hole = near * near > d ? Math.sqrt(near * near - d) : 0
          for (const [a, b] of hole ? [[x - out, x - hole], [x + hole, x + out]] : [[x - out, x + out]]) for (let c = Math.max(0, Math.ceil(a / X)); c < cols && c * X <= b; c++) put(q, c, to, this.globalAlpha)
        }
      }
    },
    drawImage (art, sx, sy, sw, sh, x, y, dx, dy) {
      this.calls.push([sx, sy, sw, sh, x, y, dx, dy])
      if (sx < -1e-6 || sy < -1e-6 || sx + sw > art.width + 1e-6 || sy + sh > art.height + 1e-6) throw new Error('outside the cover')
      box(x, y, dx, dy, (r, c) => put(r, c, art.at(sx + (c * X - x) / dx * sw, sy + (r * Y - y) / dy * sh), this.globalAlpha))
    }
  }
}

/**
 * draw: a picture's; raw(seconds): the sound, as calm() takes it. -> the largest area, in px² within any 341 × 256 px (10° of
 * the field of view), whose points flashed more than three times in one second.
 */
export function flashing (draw, raw, { w = 1280, h = 488, song, seconds = 5, fps = 60 }) {
  const c = gridCanvas(w, h); const n = c.cols * c.rows
  const ends = new Float32Array(n); const way = new Int8Array(n); const last = new Float32Array(n * 7).fill(-9); const bad = new Uint8Array(n)
  const s = newCalm(); const own = {}; const before = new Float32Array(n * 3).fill(-1)
  for (let k = 0; k < seconds * fps; k++) {
    const t = k / fps
    draw(c, w, h, calm(s, raw(t), 1 / fps), t, own, song)
    c.calls.length = 0
    for (let i = 0; i < n; i++) {
      const j = i * 3
      if (c.rgb[j] === before[j] && c.rgb[j + 1] === before[j + 1] && c.rgb[j + 2] === before[j + 2]) continue
      before[j] = c.rgb[j]; before[j + 1] = c.rgb[j + 1]; before[j + 2] = c.rgb[j + 2]
      const L = 0.2126 * lin[Math.round(c.rgb[i * 3])] + 0.7152 * lin[Math.round(c.rgb[i * 3 + 1])] + 0.0722 * lin[Math.round(c.rgb[i * 3 + 2])]
      if (!k) { ends[i] = L; continue }
      const d = L - ends[i]
      if (way[i] && Math.sign(d) === way[i]) { ends[i] = L; continue } // further the same way
      if (Math.abs(d) < 0.1 || Math.min(L, ends[i]) >= 0.8) continue
      way[i] = Math.sign(d); ends[i] = L
      // a flash is two changes, so more than three are the seventh within a second
      if (t - last[i * 7] <= 1) bad[i] = 1
      last.copyWithin(i * 7, i * 7 + 1, i * 7 + 7); last[i * 7 + 6] = t
    }
  }
  let most = 0
  const wide = Math.ceil(341 / X); const high = Math.ceil(256 / Y)
  for (let x = 0; x < c.cols; x += 4) {
    for (let y = 0; y < c.rows; y += 16) {
      let sum = 0
      for (let r = y; r < Math.min(c.rows, y + high); r++) for (let q = x; q < Math.min(c.cols, x + wide); q++) sum += bad[r * c.cols + q]
      most = Math.max(most, sum * X * Y)
    }
  }
  return most
}
export const FLASH_AREA = 21824
