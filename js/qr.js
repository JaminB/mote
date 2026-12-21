// QR codes for links (ISO/IEC 18004): byte mode, error correction level M, versions 1 to 10. A join
// link needs version 6 or 7; nothing longer is ever drawn. Pure: it returns a matrix or an SVG path.

// per version at level M: error correction codewords per block, then the data codewords of each block
const BLOCKS = [null,
  [10, [16]], [16, [28]], [26, [44]], [18, [32, 32]], [24, [43, 43]],
  [16, [27, 27, 27, 27]], [18, [31, 31, 31, 31]], [22, [38, 38, 39, 39]], [22, [36, 36, 36, 37, 37]], [26, [43, 43, 43, 43, 44]]
]
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]]
const sum = a => a.reduce((x, y) => x + y, 0)

/** How many bytes of text fit in a version. */
export const capacity = v => sum(BLOCKS[v][1]) - (v < 10 ? 2 : 3) // mode (4 bits) and length (8 or 16 bits)

/* ---- error correction: GF(256) with the polynomial 0x11d ---- */

const EXP = new Uint8Array(512); const LOG = new Uint8Array(256)
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x; LOG[x] = i
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0)
}
const mul = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0

/** The `n` Reed-Solomon codewords for `data`. */
export function ecc (data, n) {
  let gen = [1]
  for (let i = 0; i < n; i++) {
    const next = new Array(gen.length + 1).fill(0)
    gen.forEach((c, j) => { next[j] ^= c; next[j + 1] ^= mul(c, EXP[i]) })
    gen = next
  }
  const rem = new Array(n).fill(0)
  for (const b of data) {
    const f = b ^ rem.shift()
    rem.push(0)
    if (f) for (let j = 0; j < n; j++) rem[j] ^= mul(gen[j + 1], f)
  }
  return rem
}

/** The 15 format bits for a mask at level M (level bits 00). */
export function formatBits (mask) {
  let r = mask
  for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >> 9) * 0x537)
  return ((mask << 10) | r) ^ 0x5412
}

/** The 18 version bits (version 7 and up). */
export function versionBits (v) {
  let r = v
  for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >> 11) * 0x1f25)
  return (v << 12) | r
}

function codewords (bytes, v) {
  const [n, blocks] = BLOCKS[v]
  const total = sum(blocks)
  const bits = []
  const put = (x, len) => { for (let i = len - 1; i >= 0; i--) bits.push((x >> i) & 1) }
  put(4, 4); put(bytes.length, v < 10 ? 8 : 16)
  for (const b of bytes) put(b, 8)
  put(0, Math.min(4, total * 8 - bits.length))
  while (bits.length % 8) bits.push(0)
  const data = []
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2))
  for (let pad = 0xec; data.length < total; pad ^= 0xec ^ 0x11) data.push(pad)
  // the blocks are interleaved, so one damaged spot is spread over all of them
  const parts = []; let at = 0
  for (const len of blocks) { const d = data.slice(at, at += len); parts.push({ d, e: ecc(d, n) }) }
  const out = []
  for (let i = 0; i < Math.max(...blocks); i++) for (const p of parts) if (i < p.d.length) out.push(p.d[i])
  for (let i = 0; i < n; i++) for (const p of parts) out.push(p.e[i])
  return out
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  x => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
  (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0,
  (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0
]

// the patterns every code of this version has; `fixed` marks what the data and the mask leave alone
function frame (v) {
  const size = 17 + 4 * v
  const m = Array.from({ length: size }, () => new Array(size).fill(false))
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false))
  const set = (x, y, on) => { if (x >= 0 && y >= 0 && x < size && y < size) { m[y][x] = !!on; fixed[y][x] = true } }
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0) }
  const ring = (cx, cy, r, dark) => {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) set(cx + dx, cy + dy, dark(Math.max(Math.abs(dx), Math.abs(dy))))
  }
  for (const [x, y] of [[3, 3], [size - 4, 3], [3, size - 4]]) ring(x, y, 4, d => d !== 2 && d !== 4)
  const a = ALIGN[v]; const last = a.length - 1
  a.forEach((x, i) => a.forEach((y, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return // a finder is there
    ring(x, y, 2, d => d !== 1)
  }))
  if (v >= 7) {
    const b = versionBits(v)
    for (let i = 0; i < 18; i++) {
      const x = size - 11 + i % 3; const y = Math.floor(i / 3)
      set(x, y, (b >> i) & 1); set(y, x, (b >> i) & 1)
    }
  }
  return { size, m, fixed, set }
}

function drawFormat ({ size, set }, mask) {
  const b = formatBits(mask)
  const bit = i => (b >> i) & 1
  for (let i = 0; i <= 5; i++) set(8, i, bit(i))
  set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8))
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i))
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i))
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i))
  set(8, size - 8, 1)
}

function place ({ size, m, fixed }, data) {
  let i = 0
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5 // the timing column
    const up = ((right + 1) & 2) === 0
    for (let k = 0; k < size; k++) {
      const y = up ? size - 1 - k : k
      for (const x of [right, right - 1]) {
        if (fixed[y][x]) continue
        m[y][x] = i < data.length * 8 && ((data[i >> 3] >> (7 - (i & 7))) & 1) === 1
        i++
      }
    }
  }
}

/** How hard a matrix is to read: long runs, 2×2 blocks, finder look-alikes, too dark or too light. */
export function penalty (m) {
  const size = m.length
  let p = 0; let dark = 0
  for (const line of [m, m.map((_, i) => m.map(r => r[i]))]) {
    for (const row of line) {
      let run = 0
      for (let i = 0; i <= size; i++) {
        if (i > 0 && i < size && row[i] === row[i - 1]) { run++; continue }
        if (run >= 5) p += run - 2
        run = 1
      }
      const s = row.map(Number).join('')
      for (const pat of ['10111010000', '00001011101']) for (let at = s.indexOf(pat); at >= 0; at = s.indexOf(pat, at + 1)) p += 40
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      dark += m[y][x]
      if (x && y && m[y][x] === m[y - 1][x] && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x - 1]) p += 3
    }
  }
  return p + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10
}

/**
 * Text -> { size, version, mask, rows } where rows[y][x] is true for a dark module; null when the text is
 * longer than version 10 holds (213 bytes). masks: which to choose from (the tests try each one).
 */
export function encode (text, masks = MASKS.keys()) {
  const bytes = new TextEncoder().encode(String(text ?? ''))
  let v = 1
  while (v <= 10 && bytes.length > capacity(v)) v++
  if (v > 10) return null
  const f = frame(v)
  drawFormat(f, 0) // reserves its modules
  place(f, codewords(bytes, v))
  let best = null
  for (const mask of masks) {
    drawFormat(f, mask)
    const rows = f.m.map((r, y) => r.map((on, x) => f.fixed[y][x] ? on : on !== MASKS[mask](x, y)))
    const score = penalty(rows)
    if (!best || score < best.score) best = { score, mask, rows }
  }
  return { size: f.size, version: v, mask: best.mask, rows: best.rows }
}

/** The dark modules as one SVG path, moved in by the quiet zone; the picture is `size + 2 * quiet` wide. */
export function svgPath ({ size, rows }, quiet = 4) {
  let d = ''
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!rows[y][x]) continue
      let w = 1
      while (x + w < size && rows[y][x + w]) w++
      d += `M${x + quiet} ${y + quiet}h${w}v1h-${w}z`
      x += w
    }
  }
  return d
}
