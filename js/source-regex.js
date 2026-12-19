// Regular expressions for source definitions (SOURCES.md, "patterns"). A definition is written by a
// stranger and its patterns run on the page's main thread, so they never reach the browser's own
// RegExp (a backtracking engine: `(a+)+b` against "aaaa…a" takes exponential time). This is a small
// Pike VM (Thompson's construction, as in RE2): every pattern is compiled to a program of at most
// MAX_PROGRAM instructions and run over the input with all threads advancing together, so a match
// costs at most input length × program size steps whatever the pattern. Inputs are cut to MAX_INPUT
// characters, and every run counts its steps against a budget the caller hands in. Pure.
//
// Syntax: literals, `.`, classes `[a-z]`, `[^…]`, `\d \D \w \W \s \S \b \B \t \n \r \uXXXX`, escaped
// punctuation, groups `( )` and `(?: )`, `|`, `* + ? {n} {n,} {n,m}` (each may be lazy with `?`), `^ $`.
// Flags: `i`. Not supported, refused with a reason: backreferences, lookahead and lookbehind, named
// groups, flags other than `i`. Counted repetition is at most {0,100}.

export const REGEX_LIMITS = { pattern: 200, program: 1000, groups: 9, repeat: 100, input: 16 * 1024, steps: 800_000 } // steps: about 50 ms of one call (security review #9)

export class PatternError extends Error {}

const WORD = c => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95
const DIGIT = c => c >= 48 && c <= 57
const SPACE = c => c === 32 || (c >= 9 && c <= 13) || c === 160 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff
const CLASSES = { d: DIGIT, w: WORD, s: SPACE }

// ---- parser: pattern text -> tree ----
// nodes: { t: 'char', test } | { t: 'cat', list } | { t: 'alt', list } | { t: 'rep', node, min, max, lazy }
//        | { t: 'group', n, node } | { t: 'assert', kind: '^' | '$' | 'b' | 'B' } | { t: 'empty' }
function parse (src, icase) {
  let i = 0
  let groups = 0
  const fail = why => { throw new PatternError(why) }
  const peek = () => src[i]
  const fold = c => icase ? String.fromCharCode(c).toLowerCase().charCodeAt(0) : c
  const lit = code => {
    const want = fold(code)
    return icase ? c => fold(c) === want || String.fromCharCode(c).toUpperCase().charCodeAt(0) === code : c => c === code
  }

  function escape (inClass) {
    const c = src[i++]
    if (c === undefined) fail('the pattern ends with a lone backslash')
    if (/[1-9]/.test(c)) fail('backreferences (\\1) are not supported')
    if (c === 'k') fail('named backreferences are not supported')
    if (CLASSES[c]) return { test: CLASSES[c] }
    if (CLASSES[c.toLowerCase()]) { const f = CLASSES[c.toLowerCase()]; return { test: x => !f(x) } }
    if (c === 'b' || c === 'B') { if (inClass) fail('\\b is not allowed inside [ ]'); return { assert: c } }
    if (c === 't') return { code: 9 }
    if (c === 'n') return { code: 10 }
    if (c === 'r') return { code: 13 }
    if (c === 'f') return { code: 12 }
    if (c === 'v') return { code: 11 }
    if (c === '0') return { code: 0 }
    if (c === 'u') {
      const hex = src.slice(i, i + 4)
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('\\u needs four hex digits')
      i += 4
      return { code: parseInt(hex, 16) }
    }
    if (c === 'x') {
      const hex = src.slice(i, i + 2)
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) fail('\\x needs two hex digits')
      i += 2
      return { code: parseInt(hex, 16) }
    }
    if (/[A-Za-z0-9]/.test(c)) fail(`\\${c} is not a supported escape`)
    return { code: c.charCodeAt(0) }
  }

  function cls () {
    // after '['
    let neg = false
    if (peek() === '^') { neg = true; i++ }
    const parts = []
    let first = true
    while (i < src.length && (src[i] !== ']' || first)) {
      first = false
      let a
      if (src[i] === '\\') { i++; a = escape(true) } else a = { code: src.charCodeAt(i++) }
      if (a.test) { parts.push(a.test); continue }
      if (src[i] === '-' && src[i + 1] !== undefined && src[i + 1] !== ']') {
        i++
        let b
        if (src[i] === '\\') { i++; b = escape(true) } else b = { code: src.charCodeAt(i++) }
        if (b.test) fail('a range in [ ] cannot end in a class such as \\d')
        if (b.code < a.code) fail('a range in [ ] is out of order')
        const lo = a.code; const hi = b.code
        parts.push(icase
          ? c => (c >= lo && c <= hi) || ((x => x >= lo && x <= hi)(String.fromCharCode(c).toLowerCase().charCodeAt(0))) || ((x => x >= lo && x <= hi)(String.fromCharCode(c).toUpperCase().charCodeAt(0)))
          : c => c >= lo && c <= hi)
      } else parts.push(lit(a.code))
    }
    if (src[i] !== ']') fail('a [ is never closed')
    i++
    return { t: 'char', test: neg ? c => !parts.some(p => p(c)) : c => parts.some(p => p(c)) }
  }

  function atom () {
    const c = src[i]
    if (c === '(') {
      i++
      if (src[i] === '?') {
        if (src[i + 1] === ':') { i += 2; const node = alt(); if (src[i++] !== ')') fail('a ( is never closed'); return node }
        if (src[i + 1] === '=' || src[i + 1] === '!') fail('lookahead (?= (?! is not supported')
        if (src[i + 1] === '<' && (src[i + 2] === '=' || src[i + 2] === '!')) fail('lookbehind (?<= (?<! is not supported')
        if (src[i + 1] === '<') fail('named groups (?<name> are not supported')
        fail('(? groups other than (?: are not supported')
      }
      const n = ++groups
      if (n > REGEX_LIMITS.groups) fail(`more than ${REGEX_LIMITS.groups} capturing groups`)
      const node = alt()
      if (src[i++] !== ')') fail('a ( is never closed')
      return { t: 'group', n, node }
    }
    if (c === '[') { i++; return cls() }
    if (c === '.') { i++; return { t: 'char', test: x => x !== 10 && x !== 13 } }
    if (c === '^') { i++; return { t: 'assert', kind: '^' } }
    if (c === '$') { i++; return { t: 'assert', kind: '$' } }
    if (c === '\\') {
      i++
      const e = escape(false)
      if (e.assert) return { t: 'assert', kind: e.assert }
      return { t: 'char', test: e.test || lit(e.code) }
    }
    if (c === ')' ) fail('a ) has no matching (')
    if (c === '*' || c === '+' || c === '?') fail(`"${c}" has nothing to repeat`)
    if (c === '{' && /^\{\d/.test(src.slice(i))) fail('"{" has nothing to repeat')
    i++
    return { t: 'char', test: lit(c.charCodeAt(0)) }
  }

  function quant (node) {
    for (;;) {
      const c = src[i]
      let min; let max
      if (c === '*') { min = 0; max = Infinity; i++ } else if (c === '+') { min = 1; max = Infinity; i++ } else if (c === '?') { min = 0; max = 1; i++ } else if (c === '{') {
        const m = /^\{(\d{1,3})(,(\d{0,3}))?\}/.exec(src.slice(i))
        if (!m) return node // a literal {
        i += m[0].length
        min = +m[1]
        max = m[2] ? (m[3] === '' ? Infinity : +m[3]) : min
        if (max < min) fail('{n,m} with m smaller than n')
        if (min > REGEX_LIMITS.repeat || (max !== Infinity && max > REGEX_LIMITS.repeat)) fail(`counted repetition is at most {0,${REGEX_LIMITS.repeat}}`)
      } else return node
      if (node.t === 'assert') fail('an anchor such as ^ or \\b cannot be repeated')
      let lazy = false
      if (src[i] === '?') { lazy = true; i++ }
      node = { t: 'rep', node, min, max, lazy }
    }
  }

  function cat () {
    const list = []
    while (i < src.length && src[i] !== '|' && src[i] !== ')') list.push(quant(atom()))
    return list.length === 1 ? list[0] : list.length ? { t: 'cat', list } : { t: 'empty' }
  }
  function alt () {
    const list = [cat()]
    while (src[i] === '|') { i++; list.push(cat()) }
    return list.length === 1 ? list[0] : { t: 'alt', list }
  }

  const tree = alt()
  if (i < src.length) fail('a ) has no matching (')
  return { tree, groups }
}

// ---- size: worked out from the tree before anything is generated ----
// A node that can only ever match the empty string (nothing, an anchor, a zero-count repeat, groups of those)
const onlyEmpty = n => n.t === 'empty' || n.t === 'assert' || (n.t === 'rep' && (n.max === 0 || onlyEmpty(n.node))) || (n.t === 'group' && onlyEmpty(n.node)) || ((n.t === 'cat' || n.t === 'alt') && n.list.every(onlyEmpty))
// instructions gen() would emit for a node, multiplied out (Infinity past any sane size); a repeat of
// a node that can only match nothing is refused, so nothing is ever generated for nothing
function size (n) {
  switch (n.t) {
    case 'empty': return 0
    case 'char': case 'assert': return 1
    case 'cat': return n.list.reduce((a, x) => a + size(x), 0)
    case 'alt': return n.list.reduce((a, x) => a + size(x), 0) + 2 * (n.list.length - 1)
    case 'group': return size(n.node) + 2
    case 'rep': {
      if (onlyEmpty(n.node)) throw new PatternError('a repeat (*, +, ?, {n}) of something that matches nothing')
      const s = size(n.node)
      const total = n.min * s + (n.max === Infinity ? s + 2 : (n.max - n.min) * (s + 1))
      return total > 1e9 ? Infinity : total
    }
  }
  return 0
}

// ---- compiler: tree -> program ----
// ops: ['char', test] ['split', a, b] (a preferred) ['jmp', a] ['save', slot] ['assert', kind] ['match']
function compile (tree) {
  if (size(tree) + 4 > REGEX_LIMITS.program) throw new PatternError(`the pattern is too large (more than ${REGEX_LIMITS.program} steps once compiled)`)
  const prog = []
  // the compiler's own work, counted per node visited: whatever the size estimate says, a shape that
  // makes gen() walk a subtree many times without emitting anything still stops here
  let visits = 0
  const emit = op => { prog.push(op); if (prog.length > REGEX_LIMITS.program) throw new PatternError(`the pattern is too large (more than ${REGEX_LIMITS.program} steps once compiled)`); return prog.length - 1 }
  function gen (n) {
    if (++visits > 8 * REGEX_LIMITS.program) throw new PatternError('the pattern is too large to compile')
    switch (n.t) {
      case 'empty': return
      case 'char': emit(['char', n.test]); return
      case 'assert': emit(['assert', n.kind]); return
      case 'cat': for (const x of n.list) gen(x); return
      case 'group': emit(['save', n.n * 2]); gen(n.node); emit(['save', n.n * 2 + 1]); return
      case 'alt': {
        const jumps = []
        n.list.forEach((x, k) => {
          if (k < n.list.length - 1) {
            const s = emit(['split', 0, 0])
            prog[s][1] = prog.length
            gen(x)
            jumps.push(emit(['jmp', 0]))
            prog[s][2] = prog.length
          } else gen(x)
        })
        for (const j of jumps) prog[j][1] = prog.length
        return
      }
      case 'rep': {
        for (let k = 0; k < n.min; k++) gen(n.node)
        if (n.max === Infinity) {
          const s = emit(['split', 0, 0])
          const body = prog.length
          gen(n.node)
          emit(['jmp', s])
          const out = prog.length
          prog[s][1] = n.lazy ? out : body
          prog[s][2] = n.lazy ? body : out
          return
        }
        const outs = []
        for (let k = n.min; k < n.max; k++) {
          const s = emit(['split', 0, 0])
          outs.push(s)
          const body = prog.length
          gen(n.node)
          prog[s][n.lazy ? 2 : 1] = body
        }
        for (const s of outs) prog[s][n.lazy ? 1 : 2] = prog.length
      }
    }
  }
  emit(['save', 0])
  gen(tree)
  emit(['save', 1])
  emit(['match'])
  return prog
}

/**
 * pattern, flags ('' or 'i') -> a compiled pattern { exec(text, from, budget), groups }.
 * Throws PatternError with a plain reason when the pattern is not in the supported subset.
 */
export function compilePattern (pattern, flags = '') {
  if (typeof pattern !== 'string' || !pattern.length) throw new PatternError('a pattern must be some text')
  if (pattern.length > REGEX_LIMITS.pattern) throw new PatternError(`a pattern is longer than ${REGEX_LIMITS.pattern} characters`)
  if (flags !== '' && flags !== 'i') throw new PatternError('the only flag is "i" (ignore case)')
  const { tree, groups } = parse(pattern, flags === 'i')
  const prog = compile(tree)
  const slots = (groups + 1) * 2
  return {
    groups,
    /**
     * The leftmost match at or after `from`, preferring the same alternatives a backtracking engine
     * would (leftmost-first). -> { index, end, groups: [whole, g1, ...] (undefined when a group did
     * not take part) } or null. budget: { steps } counted down; running out throws PatternError.
     */
    exec (text, from = 0, budget = { steps: REGEX_LIMITS.steps }) {
      const s = String(text).slice(0, REGEX_LIMITS.input)
      const n = s.length
      let clist = []
      let matched = null
      const onList = new Int32Array(prog.length).fill(-1)
      // follow jumps, splits, saves and assertions from pc at position at; add the char/match ops
      const add = (list, pc, caps, at, gen) => {
        const stack = [[pc, caps]]
        while (stack.length) {
          const [p, c] = stack.pop()
          if (onList[p] === gen) continue
          onList[p] = gen
          if (--budget.steps < 0) throw new PatternError('the pattern took too much work on this text')
          if ((budget.steps & 4095) === 0) budget.check?.() // the caller's clock, also inside one long match
          const op = prog[p]
          switch (op[0]) {
            case 'jmp': stack.push([op[1], c]); break
            case 'split': stack.push([op[2], c], [op[1], c]); break // op[1] on top: tried first
            case 'save': { const d = c.slice(); d[op[1]] = at; stack.push([p + 1, d]); break }
            case 'assert': {
              const prev = at > 0 ? s.charCodeAt(at - 1) : -1
              const next = at < n ? s.charCodeAt(at) : -1
              const edge = (prev >= 0 && WORD(prev)) !== (next >= 0 && WORD(next))
              const ok = op[1] === '^' ? at === 0 : op[1] === '$' ? at === n : op[1] === 'b' ? edge : !edge
              if (ok) stack.push([p + 1, c])
              break
            }
            default: list.push([p, c])
          }
        }
      }
      let gen = 0
      for (let at = Math.max(0, from); at <= n; at++) {
        // a new thread starting here, lowest priority, only while nothing has matched yet
        if (!matched) add(clist, 0, new Array(slots).fill(-1), at, gen)
        if (!clist.length) { if (matched) break; gen++; continue }
        const nlist = []
        gen++
        const code = at < n ? s.charCodeAt(at) : -1
        for (const [p, c] of clist) {
          const op = prog[p]
          if (op[0] === 'match') { matched = c; break } // lower-priority threads are cut off
          if (code >= 0 && op[1](code)) add(nlist, p + 1, c, at + 1, gen)
        }
        clist = nlist
        if (matched && !clist.length) break
      }
      if (!matched) {
        // threads that reached the end
        for (const [p, c] of clist) if (prog[p][0] === 'match') { matched = c; break }
      }
      if (!matched) return null
      const out = []
      for (let g = 0; g <= groups; g++) out.push(matched[g * 2] >= 0 && matched[g * 2 + 1] >= 0 ? s.slice(matched[g * 2], matched[g * 2 + 1]) : undefined)
      return { index: matched[0], end: matched[1], groups: out }
    }
  }
}

/** Every match, left to right, at most `max`. -> [{ index, end, groups }] */
export function matchAll (re, text, max = 100, budget) {
  const out = []
  const s = String(text).slice(0, REGEX_LIMITS.input)
  let at = 0
  while (at <= s.length && out.length < max) {
    const m = re.exec(s, at, budget)
    if (!m) break
    out.push(m)
    at = m.end > m.index ? m.end : m.end + 1
  }
  return out
}

/** Replace every match with `with` (a literal; `$1`…`$9` insert groups, `$$` a dollar sign). */
export function replaceAll (re, text, replacement, budget, max = 1000) {
  const s = String(text).slice(0, REGEX_LIMITS.input)
  let out = ''
  let last = 0
  for (const m of matchAll(re, s, max, budget)) {
    out += s.slice(last, m.index) + String(replacement).replace(/\$(\$|[1-9])/g, (_, d) => d === '$' ? '$' : m.groups[+d] ?? '')
    last = m.end
  }
  return out + s.slice(last)
}
