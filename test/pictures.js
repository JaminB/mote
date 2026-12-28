// Pictures of any size, their first bytes only.
export const pad = (bytes, n = 64) => { const b = new Uint8Array(Math.max(n, bytes.length)); b.set(bytes); return b }
export const hi = v => [v >> 8, v & 255]
export const lo = v => [v & 255, v >> 8]
export const text = s => [...s].map(c => c.charCodeAt(0))
export const jpeg = (w, h, sof = 0xc0) => pad([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xff, 0xc4, 0, 3, 9, 0xff, sof, 0, 17, 8, ...hi(h), ...hi(w), 3])
export const png = (w, h) => pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...text('IHDR'), ...hi(w >>> 16), ...hi(w & 0xffff), ...hi(h >>> 16), ...hi(h & 0xffff)])
// fw, fh: its first frame's; colours: a table and a comment stand before it
export const gif = (w, h, fw = w, fh = h, colours = true) => pad([...text('GIF89a'), ...lo(w), ...lo(h), colours ? 0x80 : 0, 0, 0, ...(colours ? [0, 0, 0, 9, 9, 9, 0x21, 0xfe, 2, 1, 1, 0] : []), 0x2c, 0, 0, 0, 0, ...lo(fw), ...lo(fh), 0])
export const webp = (kind, rest) => pad([...text('RIFF'), 0, 0, 0, 0, ...text('WEBP'), ...text(kind), 0, 0, 0, 0, ...rest])
