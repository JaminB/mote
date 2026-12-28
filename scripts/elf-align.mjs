// Checks that Android libraries load on a device with 16 KB pages. No dependencies.
//
//   node scripts/elf-align.mjs <file.so>...     exits 1 when a segment is aligned to less than 16 KB
//
// Reads the ELF program headers itself: every PT_LOAD of a 64-bit little-endian library must have an alignment of
// at least 16384 and lie in the file as it does in memory, modulo that alignment.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PAGE = 16384
const PT_LOAD = 1

// bytes -> [problem], empty when the library is fine
export function problems (b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  if (b.length < 64 || v.getUint32(0) !== 0x7f454c46) return ['not an ELF file']
  if (b[4] !== 2 || b[5] !== 1) return ['not a 64-bit little-endian library']
  const at = Number(v.getBigUint64(32, true))
  const size = v.getUint16(54, true)
  const n = v.getUint16(56, true)
  if (size < 56 || at + size * n > b.length) return ['its program headers are cut off']
  const out = []
  let loads = 0
  for (let i = 0; i < n; i++) {
    const h = at + i * size
    if (v.getUint32(h, true) !== PT_LOAD) continue
    loads++
    const [offset, addr, align] = [8, 16, 48].map(o => v.getBigUint64(h + o, true))
    if (align < BigInt(PAGE)) out.push(`segment ${i} is aligned to ${align} bytes, not ${PAGE}`)
    else if (offset % align !== addr % align) out.push(`segment ${i} does not lie in the file as in memory`)
  }
  if (!loads) out.push('nothing in it is loaded')
  return out
}

function main (files) {
  if (!files.length) {
    console.error('usage: node scripts/elf-align.mjs <file.so>...')
    return 2
  }
  let bad = 0
  for (const f of files) {
    const p = problems(readFileSync(f))
    for (const t of p) console.log(`::error::${f}: ${t}`)
    if (p.length) bad++
    else console.log(`${f}: fit for 16 KB pages`)
  }
  return bad ? 1 : 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
