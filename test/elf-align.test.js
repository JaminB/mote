// scripts/elf-align.mjs: which Android libraries load on a device with 16 KB pages.
import { describe, it, expect } from 'vitest'
import { problems, PAGE } from '../scripts/elf-align.mjs'

// a 64-bit little-endian ELF file with these program headers: [type, offset, address, alignment]
function elf (segments) {
  const b = new Uint8Array(64 + 56 * segments.length)
  const v = new DataView(b.buffer)
  b.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1])
  v.setBigUint64(32, 64n, true)
  v.setUint16(54, 56, true)
  v.setUint16(56, segments.length, true)
  segments.forEach(([type, offset, addr, align], i) => {
    const h = 64 + 56 * i
    v.setUint32(h, type, true)
    v.setBigUint64(h + 8, BigInt(offset), true)
    v.setBigUint64(h + 16, BigInt(addr), true)
    v.setBigUint64(h + 48, BigInt(align), true)
  })
  return b
}

describe('elf-align', () => {
  it('takes segments aligned to 16 KB or more', () => {
    expect(problems(elf([[1, 0, 0, PAGE], [1, 0x4100, 0x8100, PAGE]]))).toEqual([])
    expect(problems(elf([[1, 0, 0, 65536]]))).toEqual([])
  })
  it('looks only at what is loaded', () => {
    expect(problems(elf([[6, 64, 64, 8], [1, 0, 0, PAGE]]))).toEqual([])
  })
  it('refuses 4 KB, and names the segment', () => {
    expect(problems(elf([[1, 0, 0, PAGE], [1, 0x1000, 0x2000, 4096]]))).toEqual(['segment 1 is aligned to 4096 bytes, not 16384'])
  })
  it('refuses a segment the system cannot map', () => {
    expect(problems(elf([[1, 0x1000, 0x2000, PAGE]]))).toHaveLength(1)
  })
  it('refuses what is no such library', () => {
    expect(problems(new Uint8Array(100))).toEqual(['not an ELF file'])
    expect(problems(new Uint8Array(3))).toEqual(['not an ELF file'])
    const narrow = elf([[1, 0, 0, PAGE]])
    narrow[4] = 1
    expect(problems(narrow)).toEqual(['not a 64-bit little-endian library'])
    expect(problems(elf([[1, 0, 0, PAGE]]).slice(0, 80))).toEqual(['its program headers are cut off'])
    expect(problems(elf([]))).toEqual(['nothing in it is loaded'])
  })
})
