// The file that the bridge fetches through a proxy to learn how fast it is (bridge/src/egress/tamper.rs, SPEED): 256 KiB
// that nothing on the way can press smaller, the same bytes each time. The bridge knows their hash, and released bridges go on
// asking for it, so neither the name nor a byte of it ever changes; another file gets another name.
//
//   node scripts/speed-file.mjs dist
//
// Only the site has it (ci.yml calls this after the build). The Android apps carry dist/ too and must not.
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const NAME = 'speed-1.bin'
export const LENGTH = 256 * 1024

/** The hashes of "mote speed 0", "mote speed 1" and so on, one after the other. */
export const bytes = () => Buffer.concat(Array.from({ length: LENGTH / 32 }, (_, i) => createHash('sha256').update('mote speed ' + i).digest()))

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2]
  if (!dir) { console.error('usage: node scripts/speed-file.mjs <directory>'); process.exit(1) }
  writeFileSync(join(dir, NAME), bytes())
  console.log('wrote', join(dir, NAME))
}
