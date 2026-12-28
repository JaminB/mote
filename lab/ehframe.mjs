// Size lab: whose functions have unwind entries (.eh_frame), from `readelf --debug-dump=frames` and `nm -S -C`.
//   node lab/ehframe.mjs <frames> <nm output>
import { readFileSync } from 'node:fs'
const [frames, nm] = process.argv.slice(2)
const syms = []
for (const l of readFileSync(nm, 'utf8').split('\n')) {
  const m = /^([0-9a-f]+) ([0-9a-f]+) [tTwW] (.+)$/.exec(l)
  if (m) syms.push({ at: parseInt(m[1], 16), size: parseInt(m[2], 16), name: m[3] })
}
syms.sort((a, b) => a.at - b.at)
const at = pc => { let lo = 0, hi = syms.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (syms[mid].at <= pc) lo = mid; else hi = mid - 1 } const s = syms[lo]; return s && pc >= s.at && pc < s.at + Math.max(s.size, 1) ? s.name : null }
const group = n => {
  if (!n) return '(no symbol)'
  let s = n
  for (;;) { const t = s.replace(/^(<|&|\*const |\*mut |mut |dyn |\[|\(|impl )/, ''); if (t === s) break; s = t }
  const m = /^([A-Za-z_][A-Za-z0-9_]*)::/.exec(s)
  return m ? m[1] : /^aws_lc_|^L[a-z]/.test(n) ? 'aws-lc (C, asm)' : '(C and others)'
}
const by = new Map(); let total = 0, count = 0
for (const l of readFileSync(frames, 'utf8').split('\n')) {
  const m = /^[0-9a-f]+ ([0-9a-f]+) [0-9a-f]+ FDE .*pc=([0-9a-f]+)\.\./.exec(l)
  if (!m) continue
  const len = parseInt(m[1], 16) + 4; const g = group(at(parseInt(m[2], 16)))
  const e = by.get(g) || { n: 0, bytes: 0 }; e.n++; e.bytes += len; by.set(g, e); total += len; count++
}
console.log(`unwind entries: ${count}, ${total.toLocaleString('en-US')} bytes`)
for (const [g, e] of [...by].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 40)) console.log(`EH ${String(e.bytes).padStart(9)} ${String(e.n).padStart(6)}  ${g}`)
