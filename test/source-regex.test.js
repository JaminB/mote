import { describe, it, expect } from 'vitest'
import { compilePattern, matchAll, replaceAll, PatternError, REGEX_LIMITS } from '../js/source-regex.js'

const m = (p, s, f = '') => compilePattern(p, f).exec(s)?.groups ?? null

describe('source-regex: matching', () => {
  it('matches literals, classes and the shorthand classes', () => {
    expect(m('abc', 'xxabcxx')).toEqual(['abc'])
    expect(m('a.c', 'abc')).toEqual(['abc'])
    expect(m('a.c', 'a\nc')).toBe(null)
    expect(m('[a-c]+', 'zzbcaz')).toEqual(['bca'])
    expect(m('[^a-c]+', 'abxyc')).toEqual(['xy'])
    expect(m('\\d+', 'size 1400 MB')).toEqual(['1400'])
    expect(m('\\D+', '12ab3')).toEqual(['ab'])
    expect(m('\\w+', '  héllo')).toEqual(['h'])
    expect(m('\\W+', 'ab--cd')).toEqual(['--'])
    expect(m('\\s+', 'a \t b')).toEqual([' \t '])
    expect(m('\\S+', '  ab ')).toEqual(['ab'])
    expect(m('[\\d.]+', 'v1.4.2')).toEqual(['1.4.2'])
    expect(m('[-a]+', 'x-a-y')).toEqual(['-a-'])
    expect(m('[a-]+', 'x-a-y')).toEqual(['-a-'])
    expect(m('[]a]+', 'x]a]')).toEqual([']a]'])
    expect(m('\\t\\n\\r\\f\\v\\0', '\t\n\r\f\v\0')).toEqual(['\t\n\r\f\v\0'])
    expect(m('\\u00e9\\x41', 'éA')).toEqual(['éA'])
    expect(m('\\.\\(\\)', 'a.()')).toEqual(['.()'])
    expect(m('a{', 'a{')).toEqual(['a{'])
  })
  it('captures groups, prefers the first alternative and greedy or lazy repetition like a backtracking engine', () => {
    expect(m('(\\d+)x(\\d+)', '1920x1080')).toEqual(['1920x1080', '1920', '1080'])
    expect(m('(a|ab)(c|bcd)', 'abcd')).toEqual(['abcd', 'a', 'bcd'])
    expect(m('(ab|a)(c|bcd)', 'abcd')).toEqual(['abc', 'ab', 'c'])
    expect(m('a+?', 'aaa')).toEqual(['a'])
    expect(m('a*?b', 'aab')).toEqual(['aab'])
    expect(m('<(.+)>', '<a><b>')).toEqual(['<a><b>', 'a><b'])
    expect(m('<(.+?)>', '<a><b>')).toEqual(['<a>', 'a'])
    expect(m('(?:ab)+', 'ababx')).toEqual(['abab'])
    expect(m('(x)?y', 'y')).toEqual(['y', undefined])
    expect(m('a??b', 'ab')).toEqual(['ab'])
  })
  it('counts repetition', () => {
    expect(m('\\d{4}', '12345')).toEqual(['1234'])
    expect(m('\\d{2,3}', '12345')).toEqual(['123'])
    expect(m('\\d{2,3}?', '12345')).toEqual(['12'])
    expect(m('\\d{2,}', 'a12345')).toEqual(['12345'])
    expect(m('^\\d{0,2}$', '')).toEqual([''])
  })
  it('anchors and word boundaries', () => {
    expect(m('^ab', 'xab')).toBe(null)
    expect(m('ab$', 'abx')).toBe(null)
    expect(m('^ab$', 'ab')).toEqual(['ab'])
    expect(m('\\bAND\\b', 'BRAND AND x')).toEqual(['AND'])
    expect(compilePattern('\\bAND\\b').exec('BRAND AND x').index).toBe(6)
    expect(m('\\Band', 'band')).toEqual(['and'])
    expect(m('x|^', 'abc')).toEqual([''])
  })
  it('ignores case with the i flag, ranges included', () => {
    expect(m('sintel', 'SINTEL', 'i')).toEqual(['SINTEL'])
    expect(m('[a-z]+', 'ABC', 'i')).toEqual(['ABC'])
    expect(m('[A-Z]+', 'abc', 'i')).toEqual(['abc'])
    expect(m('[a-z]+', 'ABC')).toBe(null)
  })
  it('finds every match and replaces with $n', () => {
    const re = compilePattern('(\\w+)@(\\w+)')
    expect(matchAll(re, 'a@b c@d').map(x => x.groups[0])).toEqual(['a@b', 'c@d'])
    expect(matchAll(compilePattern('x*'), 'ab', 10)).toHaveLength(3) // empty matches advance
    expect(matchAll(compilePattern('a'), 'aaaa', 2)).toHaveLength(2)
    expect(replaceAll(re, 'a@b c@d', '$2 at $1 $$ $9')).toBe('b at a $  d at c $ ')
    expect(replaceAll(compilePattern('\\b(?:AND|OR)\\b'), 'x AND y OR z', ' ')).toBe('x   y   z')
  })
})

describe('source-regex: refused with a reason', () => {
  const why = (p, f) => { try { compilePattern(p, f); return null } catch (e) { expect(e).toBeInstanceOf(PatternError); return e.message } }
  it('refuses what a linear-time engine cannot do and broken patterns', () => {
    expect(why('(a)\\1')).toMatch('backreferences')
    expect(why('\\k<x>')).toMatch('named backreferences')
    expect(why('a(?=b)')).toMatch('lookahead')
    expect(why('a(?!b)')).toMatch('lookahead')
    expect(why('(?<=a)b')).toMatch('lookbehind')
    expect(why('(?<!a)b')).toMatch('lookbehind')
    expect(why('(?<n>a)')).toMatch('named groups')
    expect(why('(?i)a')).toMatch('other than (?:')
    expect(why('a', 'g')).toMatch('only flag')
    expect(why('')).toMatch('some text')
    expect(why(null)).toMatch('some text')
    expect(why('a'.repeat(201))).toMatch('longer than')
    expect(why('(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)')).toMatch('capturing groups')
    expect(why('a{101}')).toMatch('at most')
    expect(why('a{1,101}')).toMatch('at most')
    expect(why('a{3,2}')).toMatch('smaller')
    expect(why('(?:(?:a{0,100}){0,100})')).toMatch('too large')
    expect(why('(a')).toMatch('never closed')
    expect(why('(?:a')).toMatch('never closed')
    expect(why('a)')).toMatch('no matching')
    expect(why(')')).toMatch('no matching')
    expect(why('[a')).toMatch('never closed')
    expect(why('*a')).toMatch('nothing to repeat')
    expect(why('{2}')).toMatch('nothing to repeat')
    expect(why('a\\')).toMatch('lone backslash')
    expect(why('\\u12')).toMatch('four hex')
    expect(why('\\x1')).toMatch('two hex')
    expect(why('\\q')).toMatch('not a supported escape')
    expect(why('[\\b]')).toMatch('inside')
    expect(why('[z-a]')).toMatch('out of order')
    expect(why('[a-\\d]')).toMatch('class')
    expect(why('^*')).toMatch('cannot be repeated')
  })
})

describe('source-regex: a stranger\'s pattern cannot hold the page', () => {
  // Each of these takes exponential (or high-polynomial) time in a backtracking engine on this input:
  // the browser's own RegExp is never given a definition's pattern, so they are not run there.
  const evil = [
    ['(a+)+b', 'a'.repeat(16000)],
    ['(a|aa)*c', 'a'.repeat(16000)],
    ['(\\d*)*x', '1'.repeat(16000)],
    ['(x+x+)+y', 'x'.repeat(16000)],
    ['(.*a){20}', 'a'.repeat(16000)],
    ['\\d*\\d*\\d*\\d*\\d*\\d*z', '9'.repeat(16000)]
  ]
  for (const [p, s] of evil) {
    it(`${p} on ${s.length} characters finishes, bounded`, () => {
      const re = compilePattern(p)
      const t0 = performance.now()
      const budget = { steps: REGEX_LIMITS.steps * 10 }
      let out
      try { out = re.exec(s, 0, budget) } catch (e) { out = e }
      const ms = performance.now() - t0
      // either it answers (linear time) or it runs out of its step budget and says so: never hangs
      expect(out === null || out instanceof PatternError || Array.isArray(out.groups)).toBe(true)
      expect(ms).toBeLessThan(5000)
    })
  }
  it('stops with a reason when the step budget runs out', () => {
    const re = compilePattern('(a|aa)*c')
    expect(() => re.exec('a'.repeat(5000), 0, { steps: 1000 })).toThrow('too much work')
  })
  it('cuts the input to REGEX_LIMITS.input characters', () => {
    const re = compilePattern('b')
    expect(re.exec('a'.repeat(REGEX_LIMITS.input) + 'b')).toBe(null)
    expect(replaceAll(re, 'a'.repeat(REGEX_LIMITS.input + 10), 'x')).toHaveLength(REGEX_LIMITS.input)
  })
})

// Security review #4: counted repeats of an empty body generated nothing but looped min/max times each,
// so the program-size limit never tripped (5 levels of {100}: 50 s inside validation).
describe('source-regex: the compiled size is known before anything is generated', () => {
  const nest = n => { let p = '(?:)'; for (let i = 0; i < n; i++) p = '(?:' + p + '{100})'; return p }
  it('refuses a repeat of something that can only match nothing, at once', () => {
    for (const n of [1, 3, 5, 8]) {
      const a = performance.now()
      expect(() => compilePattern(nest(n)), String(n)).toThrow(/matches nothing/)
      expect(performance.now() - a).toBeLessThan(50)
    }
    expect(() => compilePattern('(?:^){2,9}')).toThrow(/matches nothing|cannot be repeated/)
    expect(() => compilePattern('(\\b)*')).toThrow(/matches nothing|cannot be repeated/)
  })
  it('refuses a pattern too large once multiplied out, without building it', () => {
    const a = performance.now()
    expect(() => compilePattern('(?:(?:(?:(?:a{100}){100}){100}){100})')).toThrow('too large')
    expect(() => compilePattern('(?:a{0,100}){0,100}')).toThrow('too large')
    expect(performance.now() - a).toBeLessThan(50)
    expect(compilePattern('(?:ab?){2,30}').exec('abababab').groups[0]).toBe('abababab')
    expect(compilePattern('a{0,100}').exec('aaa').groups[0]).toBe('aaa')
  })
})

// Security review #9: one call could hold the thread for most of a second inside its step budget; the
// caller's clock is now consulted while it runs.
describe('source-regex: the caller\'s clock is consulted while a pattern runs', () => {
  it('calls budget.check every few thousand steps, and its throw ends the match', () => {
    const r = compilePattern('(?:a|b)*c')
    let calls = 0
    r.exec('ab'.repeat(8000), 0, { steps: REGEX_LIMITS.steps, check: () => { calls++ } })
    expect(calls).toBeGreaterThan(3)
    expect(() => r.exec('ab'.repeat(8000), 0, { steps: REGEX_LIMITS.steps, check: () => { throw new Error('late') } })).toThrow('late')
  })
})

// CodeRabbit on 572b795: a zero-count repeat emits nothing, so the size estimate was 0 while the
// compiler still walked the subtree once per enclosing repetition. The compiler counts its own work now.
describe('source-regex: compiling is bounded for every shape', () => {
  it('nested repeats around a zero-count repeat are refused quickly', () => {
    for (const p of ['(?:(?:(?:a{0}){100}){100}){100}', '(?:(?:(?:a{0,0}){100}){100}){100}', '(?:(?:(?:(?:a{0})){99}){99}){99}x', '(?:(?:(?:(?:(?:a{0}){100}){100}){100}){100}){100}']) {
      const t = performance.now()
      expect(() => compilePattern(p), p).toThrow(/nothing|too large|too much work/)
      expect(performance.now() - t, p).toBeLessThan(50)
    }
    expect(compilePattern('a{0}b').exec('b', 0, { steps: 1000 })).toBeTruthy() // a lone {0} still means nothing
  })
  it('fuzz: random nestings of repeats, groups and alternations compile or are refused within 50 ms', () => {
    let seed = 7
    const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
    const atoms = ['a', '', '^', '\\b', '[a-z]', '.', 'a{0}', '(?:)', '()']
    const quants = ['', '*', '+', '?', '{0}', '{0,0}', '{2}', '{0,3}', '{100}', '{99,100}', '{1,}']
    const build = d => {
      if (d === 0) return atoms[rnd(atoms.length)]
      const k = rnd(3)
      const inner = k === 0 ? build(d - 1) + build(d - 1) : k === 1 ? build(d - 1) + '|' + build(d - 1) : build(d - 1)
      return '(?:' + inner + ')' + quants[rnd(quants.length)]
    }
    let worst = 0
    for (let n = 0; n < 3000; n++) {
      const p = build(1 + rnd(5))
      if (p.length > REGEX_LIMITS.pattern) continue
      const t = performance.now()
      try { compilePattern(p) } catch (e) { if (!(e instanceof PatternError)) throw e }
      worst = Math.max(worst, performance.now() - t)
    }
    expect(worst).toBeLessThan(50)
  })
})
