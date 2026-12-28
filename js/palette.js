// The four colours of a picture, taken from the album's cover: `bg` the ground, `a` and `b`, and `ink` for words. Pure: the
// caller reads the pixels of a small copy of the cover, visuals.js paints.
//
// What always holds:
//   ink on bg  a contrast of 7:1 and more (it comes to about 16)
//   a on bg    less than 10 % of luminance apart, so nothing done with those two can be a flash (spectrum.js calm), and as
//              far apart as that allows: 2.7:1. The 3:1 of WCAG 1.4.11 cannot be had with it: it needs a ≥ 3 bg + 0.1. So
//              `a` alone never says what has to be understood.
//   none is a saturated red, which WCAG 2.3.1 counts by a rule of its own
const GROUND = 0.003; const APART = 0.095; const B = [0.3, 0.55]; const INK = 0.8 // relative luminances

const linear = v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
const coded = v => v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055
const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const parse = hex => [1, 3, 5].map(i => linear(parseInt(hex.slice(i, i + 2), 16) / 255))

/** of '#rrggbb' */
export const luminance = hex => lum(parse(hex))
export function contrast (x, y) {
  const [p, q] = [luminance(x), luminance(y)]
  return (Math.max(p, q) + 0.05) / (Math.min(p, q) + 0.05)
}
/** WCAG 2.3.1: red is 80 % and more of the light. */
export function saturatedRed (hex) {
  const [r, g, b] = parse(hex)
  return r > 0 && r / (r + g + b) >= 0.8
}

// OKLab (Björn Ottosson, 2020): there a hue keeps its look when its lightness changes
function toLab ([r, g, b]) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]
}
function toRgb (L, a, b) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
}
const hexOf = rgb => '#' + rgb.map(v => Math.round(coded(clamp(v, 0, 1)) * 255).toString(16).padStart(2, '0')).join('')

// A colour of this hue at exactly this luminance, as strong as the screen can show it and as red may be.
function paint (hue, chroma, want) {
  for (let c = chroma; ; c = c < 0.005 ? 0 : c * 0.92) {
    let lo = 0; let hi = 1.2; let rgb
    for (let n = 0; n < 30; n++) {
      const L = (lo + hi) / 2
      rgb = toRgb(L, c * Math.cos(hue), c * Math.sin(hue))
      if (lum(rgb) < want) lo = L; else hi = L
    }
    const shown = rgb.every(v => v > -0.0005 && v < 1.0005)
    if (!c || (shown && rgb[0] < 0.72 * (rgb[0] + rgb[1] + rgb[2]))) return hexOf(rgb)
  }
}

/** A colour as it looks at this strength on another, itself opaque. */
export function tint (color, on, k) {
  const much = k > 0 ? Math.min(1, k) : 0 // NaN: 0
  const [x, y] = [color, on].map(c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)))
  return '#' + x.map((v, i) => Math.round(y[i] + (v - y[i]) * much).toString(16).padStart(2, '0')).join('')
}

/** For a system that asks for more contrast: `a` at 4.5:1 on the ground. It may not jump then (spectrum.js steady). */
export function stronger (pal) {
  const [, a, b] = toLab(parse(pal.a))
  return { ...pal, a: paint(Math.atan2(b, a), Math.hypot(a, b), 0.2) }
}

/** Without a cover: Mote's own (style.css --bg, --accent, --text), and the accent darkened. */
export const PLAIN = { bg: '#0d0f10', a: '#17645d', b: '#2dd4bf', ink: '#eceff0' }

const HUES = 24
const apart = (x, y) => { const d = Math.abs(x - y) % HUES; return Math.min(d, HUES - d) }
/** pixels: RGBA bytes, as getImageData gives them (64 × 64 is plenty). -> { bg, a, b, ink }, each '#rrggbb' */
export function paletteOf (pixels) {
  // the light and colour of each hue, weighed by how strong the colour is: a grey says nothing about hue
  const hues = Array.from({ length: HUES }, () => ({ w: 0, a: 0, b: 0, y: 0 }))
  let seen = 0; let light = 0
  for (let i = 0; i + 3 < (pixels?.length || 0); i += 4) {
    if (pixels[i + 3] < 128) continue
    const rgb = [linear(pixels[i] / 255), linear(pixels[i + 1] / 255), linear(pixels[i + 2] / 255)]
    const [, a, b] = toLab(rgb); const c = Math.hypot(a, b); const y = lum(rgb)
    seen++; light += y
    if (c < 0.03) continue
    const g = hues[Math.floor((Math.atan2(b, a) / (2 * Math.PI) + 1) * HUES) % HUES]
    g.w += c; g.a += a * c; g.b += b * c; g.y += y * c
  }
  if (!seen) return PLAIN
  const all = hues.reduce((s, g) => s + g.w, 0)
  // black and white
  if (all / seen < 0.004) return { bg: paint(0, 0, GROUND), a: paint(0, 0, GROUND + APART), b: paint(0, 0, clamp(light / seen, ...B)), ink: paint(0, 0, INK) }
  const at = g => ({ hue: Math.atan2(g.b, g.a), chroma: clamp(Math.hypot(g.a, g.b) / g.w, 0.05, 0.2), y: g.y / g.w })
  const first = hues.reduce((m, g, i) => g.w > hues[m].w ? i : m, 0)
  // the second: far from the first counts as much as being much of the picture, but it has to be some of it
  const score = (g, i) => apart(i, first) >= 3 && g.w > all * 0.03 ? Math.sqrt(g.w / all) * apart(i, first) : 0
  const second = hues.reduce((m, g, i) => score(g, i) > score(hues[m], m) ? i : m, first)
  // the darker of the two is `a`; of one hue alone, `b` is its light
  const [d, l] = [at(hues[first]), at(hues[second])].sort((x, y) => x.y - y.y)
  return {
    bg: paint(d.hue, 0.02, GROUND),
    a: paint(d.hue, d.chroma, GROUND + APART),
    b: paint(l.hue, l.chroma, clamp(l.y, ...B)),
    ink: paint(l.hue, 0.015, INK)
  }
}
