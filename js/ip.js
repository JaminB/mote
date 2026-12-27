// IPv4 addresses, for the words and for what may be written where. Pure.

/** RFC 1918 or CGNAT/Tailscale (100.64.0.0/10). The bridge enforces by itself what it may call. */
export function isPrivate (ip) {
  const o = String(ip).split('.').map(Number)
  if (o.length !== 4 || o.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false
  return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168) || (o[0] === 100 && o[1] >= 64 && o[1] <= 127)
}
