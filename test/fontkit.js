// A small font made here: letters of 5 by 7 squares, so that a test can show an embedded font without any font file.
const ART = {
  a: '01110 00001 01111 10001 01111', b: '10000 10000 11110 10001 10001 10001 11110', c: '01111 10000 10000 10000 01111', d: '00001 00001 01111 10001 10001 10001 01111',
  e: '01110 10001 11111 10000 01110', f: '00110 01000 11100 01000 01000 01000 01000', g: '01111 10001 01111 00001 01110', h: '10000 10000 11110 10001 10001 10001 10001',
  i: '00100 00000 01100 00100 00100 00100 01110', j: '00010 00000 00110 00010 00010 10010 01100', k: '10000 10010 10100 11000 10100 10010 10001', l: '01100 00100 00100 00100 00100 00100 01110',
  m: '11010 10101 10101 10101 10101', n: '11110 10001 10001 10001 10001', o: '01110 10001 10001 10001 01110', p: '11110 10001 11110 10000 10000', q: '01111 10001 01111 00001 00001',
  r: '10110 11000 10000 10000 10000', s: '01111 10000 01110 00001 11110', t: '01000 11100 01000 01000 01000 01001 00110', u: '10001 10001 10001 10001 01111', v: '10001 10001 10001 01010 00100',
  w: '10001 10101 10101 10101 01010', x: '10001 01010 00100 01010 10001', y: '10001 10001 01111 00001 01110', z: '11111 00010 00100 01000 11111', '.': '00100', ',': '00100 01000'
}
const bytes = (...fields) => fields.flatMap(([n, v]) => Array.from({ length: n }, (_, i) => Math.floor(v / 256 ** (n - 1 - i)) & 255))
const w = (...v) => bytes(...v.map(x => [2, x < 0 ? x + 65536 : x]))
const l = (...v) => bytes(...v.map(x => [4, x]))
const pad = a => [...a, ...Array((4 - a.length % 4) % 4).fill(0)]

function glyph (art) {
  const rows = art.split(' ')
  const at = []
  rows.forEach((r, y) => [...r].forEach((c, x) => { if (c === '1') at.push([60 + x * 100, (rows.length - 1 - y) * 100]) }))
  const xs = at.map(p => p[0]); const ys = at.map(p => p[1])
  const points = at.flatMap(([x, y]) => [[x, y], [x, y + 100], [x + 100, y + 100], [x + 100, y]])
  const steps = k => points.flatMap((p, i) => w(p[k] - (points[i - 1]?.[k] ?? 0)))
  return pad([...w(at.length, Math.min(...xs), Math.min(...ys), Math.max(...xs) + 100, Math.max(...ys) + 100), ...at.flatMap((_, i) => w(i * 4 + 3)), ...w(0), ...points.map(() => 1), ...steps(0), ...steps(1)])
}

/** -> the bytes of a TrueType font with the small letters, the large ones as the same, a space, `.` and `,`. */
export function fontBytes (family = 'Made Up') {
  const names = Object.keys(ART)
  const shapes = [[], ...names.map(n => glyph(ART[n])), []] // the first: for what it does not have; the last: a space
  const space = shapes.length - 1
  const map = new Map([[32, space]])
  names.forEach((n, i) => { map.set(n.codePointAt(0), i + 1); map.set(n.toUpperCase().codePointAt(0), i + 1) })
  const codes = [...map].sort((a, b) => a[0] - b[0])
  const ends = [...codes, [0xffff, 0]]
  const n = ends.length
  const cmap4 = [...w(4, 16 + n * 8, 0, n * 2, 2 ** Math.floor(Math.log2(n)) * 2, Math.floor(Math.log2(n)), n * 2 - 2 ** Math.floor(Math.log2(n)) * 2), ...ends.flatMap(c => w(c[0])), ...w(0), ...ends.flatMap(c => w(c[0])), ...ends.flatMap(([c, g], i) => w(i === n - 1 ? 1 : (g - c + 65536) % 65536)), ...ends.flatMap(() => w(0))]
  const offsets = shapes.reduce((a, s) => [...a, a.at(-1) + s.length], [0])
  const strings = [[1, family], [2, 'Regular'], [3, family], [4, family], [5, 'Version 1'], [6, family.replace(/\s/g, '')]]
  const text = strings.map(([, s]) => [...s].flatMap(c => w(c.charCodeAt(0))))
  let run = 0
  const tables = {
    'OS/2': [...w(4, 600, 400, 5, 0, 650, 600, 0, 75, 650, 600, 0, 350, 50, 300, 0), ...Array(10).fill(0), ...l(1, 0, 0, 0), ...[77, 65, 68, 69], ...w(64, 32, 122, 700, -200, 0, 800, 200), ...l(1, 0), ...w(500, 700, 0, 32, 1)],
    cmap: [...w(0, 1, 3, 1), ...l(12), ...cmap4],
    glyf: shapes.flat(),
    head: [...l(0x10000, 0x10000, 0, 0x5f0f3cf5), ...w(0, 1000), ...l(0, 0, 0, 0), ...w(0, 0, 700, 700, 0, 8, 2, 1, 0)],
    hhea: [...l(0x10000), ...w(800, -200, 0, 640, 0, 0, 600, 1, 0, 0, 0, 0, 0, 0, 0, shapes.length)],
    hmtx: shapes.flatMap((s, i) => w(i === space ? 360 : 640, 0)),
    loca: l(...offsets),
    maxp: [...l(0x10000), ...w(shapes.length, 140, 35, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0)],
    name: [...w(0, strings.length, 6 + strings.length * 12), ...strings.flatMap(([id], i) => { const at = run; run += text[i].length; return w(3, 1, 0x409, id, text[i].length, at) }), ...text.flat()],
    post: [...l(0x30000, 0), ...w(-100, 50), ...l(0, 0, 0, 0, 0)]
  }
  const list = Object.entries(tables)
  const sum = a => { let s = 0; const p = pad(a); for (let i = 0; i < p.length; i += 4) s = (s + ((p[i] << 24 | p[i + 1] << 16 | p[i + 2] << 8 | p[i + 3]) >>> 0)) >>> 0; return s }
  let at = 12 + list.length * 16
  const dir = list.flatMap(([tag, t]) => { const d = [...[...tag].map(c => c.charCodeAt(0)), ...l(sum(t), at, t.length)]; at += pad(t).length; return d })
  return Uint8Array.from([...l(0x10000), ...w(list.length, 128, 3, list.length * 16 - 128), ...dir, ...list.flatMap(([, t]) => pad(t))])
}
