// Counts a picture's flashes as WCAG 2.3.1 does, on a stand-in canvas: a grid of points that knows only rectangles. Words
// are filled as whole blocks, which is more than any letters cover.
import { calm, newCalm } from '../js/spectrum.js'

const X = 16; const Y = 2 // px between points: a mark of 2 px is still met
const lin = Array.from({ length: 256 }, (_, v) => v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)

const STATE = ['fillStyle', 'globalAlpha', 'globalCompositeOperation', 'font']
export function gridCanvas (w, h) {
  const kept = []
  const cols = Math.ceil(w / X); const rows = Math.ceil(h / Y)
  const rgb = new Float32Array(cols * rows * 3)
  return {
    cols,
    rows,
    rgb,
    calls: [],
    fillStyle: '#000000',
    globalAlpha: 1,
    font: '',
    globalCompositeOperation: 'source-over',
    save () { kept.push(STATE.map(k => this[k])) },
    restore () { kept.pop().forEach((v, n) => { this[STATE[n]] = v }) },
    fillRect (x, y, dx, dy) {
      this.calls.push([x, y, dx, dy, this.globalAlpha])
      const to = [1, 3, 5].map(i => parseInt(this.fillStyle.slice(i, i + 2), 16)); const k = this.globalAlpha
      for (let r = Math.max(0, Math.ceil(y / Y)); r < rows && r * Y < y + dy; r++) {
        for (let c = Math.max(0, Math.ceil(x / X)); c < cols && c * X < x + dx; c++) {
          for (let n = 0, at = (r * cols + c) * 3; n < 3; n++) rgb[at + n] += (to[n] - rgb[at + n]) * k
        }
      }
    },
    size () { return +/(\d+)px/.exec(this.font)[1] },
    measureText (text) { return { width: text.length * this.size() * 0.5 } },
    fillText (text, x, y) { this.fillRect(x, y - this.size() * 0.75, this.measureText(text).width, this.size() * 0.75) }
  }
}

/**
 * draw: a picture's; raw(seconds): the sound, as calm() takes it. -> the largest area, in px² within any 341 × 256 px (10° of
 * the field of view), whose points flashed more than three times in one second.
 */
export function flashing (draw, raw, { w = 1280, h = 488, song, seconds = 5, fps = 60 }) {
  const c = gridCanvas(w, h); const n = c.cols * c.rows
  const ends = new Float32Array(n); const way = new Int8Array(n); const last = new Float32Array(n * 7).fill(-9); const bad = new Uint8Array(n)
  const s = newCalm(); const own = {}
  for (let k = 0; k < seconds * fps; k++) {
    const t = k / fps
    draw(c, w, h, calm(s, raw(t), 1 / fps), t, own, song)
    c.calls.length = 0
    for (let i = 0; i < n; i++) {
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
