// A picture for the music player described in JSON by a plugin (docs/pictures.md): a scene of layers, each one shape, once or
// repeated. Pure: this checks a stranger's file and gives a clean copy of it, visual-scene.js draws that. A scene holds
// numbers and words of the lists below, nothing else: no expressions, no addresses, no text or picture of its own. One thing
// it does not know refuses the whole file, with a sentence for its author.
import { imitates, checkText } from './plugin-manifest.js'

export const SCENE_LIMITS = { bytes: 16 * 1024, layers: 16, repeat: 64, marks: 256, name: 24, number: 10, paint: 8 }
export const FROM = ['level', 'bass', 'mid', 'treble', 'beat', 'band', 'time']
export const COLORS = ['bg', 'a', 'b', 'ink']
// the shapes and their numbers: `may`, those with a value when left out; `fixed`, those that take a plain number only
export const SHAPES = {
  ring: { needs: ['x', 'y', 'r', 'width'] },
  disc: { needs: ['x', 'y', 'r'] },
  rect: { needs: ['x', 'y', 'w', 'h'] },
  bar: { needs: ['x', 'y', 'w', 'h'] },
  line: { needs: ['x', 'y', 'x2', 'y2', 'width'] },
  text: { needs: ['x', 'y'], fixed: ['size'] },
  cover: { needs: [], fixed: ['x', 'y', 'size'] }
}
const FIELDS = ['title', 'artist', 'album']; const ALIGN = ['left', 'center', 'right']; const WEIGHT = ['light', 'bold']
/** Mote's own pictures (visuals.js): a plugin's cannot have their names. */
export const OWN_NAMES = ['cover', 'words', 'tiles', 'bars', 'disc', 'ridge']
const LOCAL_ID = /^[a-z][a-z0-9-]{0,31}$/

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const say = v => typeof v === 'string' ? JSON.stringify(v.slice(0, 40)) : typeof v === 'number' || typeof v === 'boolean' || v == null ? String(v) : Array.isArray(v) ? 'a list' : 'an object'
const amongst = names => names.map(n => `"${n}"`).join(', ')

// what 1 is, for an author who thought in pixels
const ONE = { x: 'the full width', x2: 'the full width', w: 'the full width', y: 'the full height', y2: 'the full height', h: 'the full height', strength: 'the full colour' }
const missing = (errors, v, what) => v === undefined && !!errors.push(`${what} is missing`)
function plain (errors, v, what, k) {
  if (missing(errors, v, what)) return 0
  if (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= SCENE_LIMITS.number) return v
  errors.push(`${what} must be a number from -${SCENE_LIMITS.number} to ${SCENE_LIMITS.number}, not ${say(v)}${typeof v === 'number' && k ? `; 1 is ${ONE[k] || 'the shorter side'}` : ''}`)
  return 0
}
// A number, or { base, step, from, by }: base + step × the copy's place + by × what it follows.
function value (errors, v, what, key) {
  if (missing(errors, v, what)) return { base: 0, step: 0, from: null, by: 0 }
  if (!isObj(v)) return { base: typeof v === 'number' ? plain(errors, v, what, key) : (errors.push(`${what} must be a number or { "base", "step", "from", "by" }, not ${say(v)}`), 0), step: 0, from: null, by: 0 }
  for (const k of Object.keys(v)) if (!['base', 'step', 'from', 'by'].includes(k)) errors.push(`${what} has the unknown field ${say(k)}`)
  if (v.from != null && !FROM.includes(v.from)) errors.push(`${what} can follow ${amongst(FROM)}, not ${say(v.from)}`)
  if ((v.from == null) !== (v.by == null)) errors.push(`${what} needs "from" and "by" together`)
  const n = k => v[k] == null ? 0 : plain(errors, v[k], `"${k}" of ${what}`, key)
  return { base: n('base'), step: n('step'), from: v.from ?? null, by: n('by') }
}

function layer (errors, l, at) {
  if (!isObj(l)) { errors.push(`${at} must be an object`); return null }
  if (missing(errors, l.shape, `${at}: "shape"`)) return null
  if (typeof l.shape !== 'string' || !Object.hasOwn(SHAPES, l.shape)) { errors.push(`${at}: "shape" must be one of ${amongst(Object.keys(SHAPES))}, not ${say(l.shape)}`); return null }
  const { needs, fixed = [] } = SHAPES[l.shape]
  const cover = l.shape === 'cover'; const text = l.shape === 'text'
  const known = ['shape', ...needs, ...fixed, ...(cover ? [] : ['color', 'strength']), ...(text ? ['field', 'align', 'weight'] : cover ? [] : ['repeat'])]
  for (const k of Object.keys(l)) if (!known.includes(k)) errors.push(`${at}: a ${l.shape} has no ${say(k)}`)
  const out = { shape: l.shape, repeat: 1, values: {} }
  for (const k of needs) out.values[k] = value(errors, l[k], `${at}: "${k}"`, k)
  for (const k of fixed) out[k] = plain(errors, l[k], `${at}: "${k}"`, k)
  if (typeof l.size === 'number' && fixed.includes('size') && !(l.size > 0)) errors.push(`${at}: "size" must be more than 0`)
  if (cover) return out
  if (!missing(errors, l.color, `${at}: "color"`) && !COLORS.includes(l.color)) errors.push(`${at}: "color" must be one of ${amongst(COLORS)}, not ${say(l.color)}`)
  out.color = l.color
  out.values.strength = value(errors, l.strength ?? 1, `${at}: "strength"`, 'strength')
  if (text) {
    const choose = (k, of, other) => { if ((l[k] != null || other == null) && !missing(errors, l[k], `${at}: "${k}"`)) { if (!of.includes(l[k])) errors.push(`${at}: "${k}" must be one of ${amongst(of)}, not ${say(l[k])}`) } return l[k] ?? other }
    return { ...out, field: choose('field', FIELDS), align: choose('align', ALIGN, 'left'), weight: choose('weight', WEIGHT, 'light') }
  }
  if (l.repeat != null && !(Number.isInteger(l.repeat) && l.repeat >= 1 && l.repeat <= SCENE_LIMITS.repeat)) errors.push(`${at}: "repeat" must be a whole number from 1 to ${SCENE_LIMITS.repeat}, not ${say(l.repeat)}`)
  else out.repeat = l.repeat ?? 1
  return out
}

export const clamp = (v, lo, hi) => v > lo ? Math.min(hi, v) : lo // NaN: lo
/** Every number is cut to these, wherever a scene sends it (docs/pictures.md says so too). */
export const RANGE = { x: [-1, 2], y: [-1, 2], x2: [-1, 2], y2: [-1, 2], w: [0, 2], h: [0, 2], r: [0, 2], width: [0, 0.5], strength: [0, 1] }
/** The number k of copy i, cut to its range. to: what it follows, 0 to 1. The one place where this is worked out. */
export const valueAt = (l, k, i, to = 0) => { const v = l.values[k]; return clamp(v.base + v.step * i + v.by * to, ...RANGE[k]) }
/** What 1 is in px: x and w count in the stage's width, y and h in its height, the others in the shorter of the two. */
export const unit = (k, w, h) => k === 'strength' ? 1 : k === 'x' || k === 'x2' || k === 'w' ? w : k === 'y' || k === 'y2' || k === 'h' ? h : Math.min(w, h)
/** The size of a text or a cover in px: these do not move. */
export const sizeAt = (l, w, h) => clamp(l.size, 0.01, l.shape === 'text' ? 1 : 2) * Math.min(w, h)

/** Where copy i of a layer can ever be on a stage of w × h, all it follows from 0 to 1. -> { area: px² of that place, hi(k), lo(k): the most and least a number can be, in px } */
export function around (l, i, w, h) {
  const ends = k => [0, 1].map(to => valueAt(l, k, i, to) * unit(k, w, h))
  const lo = k => Math.min(...ends(k)); const hi = k => Math.max(...ends(k))
  const [left, right, top, bottom] = l.shape === 'ring' || l.shape === 'disc'
    ? (r => [lo('x') - r, hi('x') + r, lo('y') - r, hi('y') + r])(hi('r') + (l.shape === 'ring' ? hi('width') / 2 : 0))
    : l.shape === 'line'
      ? [Math.min(lo('x'), lo('x2')) - hi('width'), Math.max(hi('x'), hi('x2')) + hi('width'), Math.min(lo('y'), lo('y2')) - hi('width'), Math.max(hi('y'), hi('y2')) + hi('width')]
      : [lo('x'), hi('x') + hi('w'), lo('y') - (l.shape === 'bar' ? hi('h') : 0), hi('y') + (l.shape === 'bar' ? 0 : hi('h'))]
  return { area: Math.max(0, clamp(right, 0, w) - clamp(left, 0, w)) * Math.max(0, clamp(bottom, 0, h) - clamp(top, 0, h)), hi, lo }
}
/** At most how many times over a layer paints the whole stage in one frame, everything at its largest. */
export function paints (l, w, h) {
  if (l.shape === 'cover') return Math.min(1, sizeAt(l, w, h) ** 2 / (w * h))
  if (l.shape === 'text') return Math.min(1, 1.3 * sizeAt(l, w, h) / h)
  let sum = 0
  for (let i = 0; i < l.repeat; i++) {
    const { area, hi, lo } = around(l, i, w, h)
    const full = {
      disc: () => Math.PI * hi('r') ** 2,
      ring: () => Math.PI * ((hi('r') + hi('width') / 2) ** 2 - Math.max(0, hi('r') - hi('width') / 2) ** 2),
      line: () => { // drawn no wider than it is long (visual-scene.js)
        const far = (a, b) => Math.max(hi(b) - lo(a), hi(a) - lo(b)); const long = Math.hypot(far('x', 'x2'), far('y', 'y2')); const thick = Math.min(hi('width'), long)
        return Math.min(long, Math.hypot(w, h) + thick) * thick
      }
    }[l.shape] || (() => hi('w') * hi('h'))
    sum += Math.min(area, full())
  }
  return sum / (w * h)
}
const STAGES = [[1280, 488], [390, 340], [390, 700]] // a wide window, and phones

/** json: a parsed scene file. -> { def: { id, name, layers } or null, errors: [plain sentences] } */
export function parseScene (json) {
  const errors = []
  if (!isObj(json)) return { def: null, errors: ['a picture must be a JSON object'] }
  for (const k of Object.keys(json)) if (!['mote', 'id', 'name', 'layers'].includes(k)) errors.push(`unknown field ${say(k)}`)
  if (json.mote !== 'visual') errors.push('"mote" must be "visual"')
  if (typeof json.id !== 'string' || !LOCAL_ID.test(json.id)) errors.push('"id" must be a short lowercase name such as "rings"')
  checkText(errors, json.name, 'name', SCENE_LIMITS.name)
  if (typeof json.name === 'string' && (imitates(json.name) || imitates(json.name, OWN_NAMES))) errors.push('"name" must not be one of Mote\'s own names')
  const layers = Array.isArray(json.layers) ? json.layers : []
  if (layers !== json.layers) { if (!missing(errors, json.layers, '"layers"')) errors.push(`"layers" must be a list, not ${say(json.layers)}`) } else if (!layers.length || layers.length > SCENE_LIMITS.layers) errors.push(`"layers" must list 1 to ${SCENE_LIMITS.layers} layers`)
  const clean = layers.slice(0, SCENE_LIMITS.layers).map((l, n) => layer(errors, l, `layer ${n + 1}`))
  const marks = clean.reduce((n, l) => n + (l?.repeat || 1), 0)
  if (marks > SCENE_LIMITS.marks) errors.push(`it draws ${marks} shapes in a frame, with every "repeat" counted; ${SCENE_LIMITS.marks} are allowed`)
  // whether a picture is worth its time is seen only once it draws: one that covers the stage again and again would still
  // keep the graphics chip busy at half the size and on every second frame
  if (!errors.length) {
    const [most, all] = STAGES.map(([w, h]) => { const each = clean.map(l => paints(l, w, h)); return [each, each.reduce((a, b) => a + b, 0)] }).sort((a, b) => b[1] - a[1])[0]
    const first = most.indexOf(Math.max(...most))
    if (all > SCENE_LIMITS.paint) errors.push(`it can paint the whole picture ${Math.ceil(all)} times over in a frame; ${SCENE_LIMITS.paint} times are allowed. The most is layer ${first + 1}, a ${clean[first].shape}: ${Math.max(1, Math.round(most[first]))} times`)
  }
  return errors.length ? { def: null, errors } : { def: { id: json.id, name: json.name.trim(), layers: clean }, errors }
}
