'use strict'
// Reading the lists: one address a line, "ip:port" or "socks5://ip:port". Whatever else a line holds is left out.

const LINE = /^(?:socks5:\/\/)?((?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?!$)|(?=:))){4}):(\d{1,5})$/i
const MOST = 20000 // lines of one list

/** from: the lowest port that is tried. -> { list, low: "host:port" of those left out for their port } */
function parse (text, from) {
  const out = { list: [], low: [] }
  for (const line of String(text).split('\n', MOST)) {
    const m = LINE.exec(line.trim())
    const port = m ? +m[2] : 0
    if (port < 1 || port > 65535) continue
    if (port >= from) out.list.push({ host: m[1], port }); else out.low.push(m[1] + ':' + port)
  }
  return out
}

/** lists: { id: [{ host, port }] } -> Map(host -> { host, port, on: how many lists name it, candidate }), one port for each address. */
function merge (lists, sources) {
  const on = new Map() // host:port -> Set of lists
  const all = new Map()
  for (const s of sources) {
    for (const a of lists[s.id] || []) {
      const key = a.host + ':' + a.port
      if (!on.has(key)) on.set(key, new Set())
      on.get(key).add(s.id)
      const was = all.get(key)
      all.set(key, { ...a, candidate: s.gives === 'candidates' || !!(was && was.candidate) })
    }
  }
  const out = new Map()
  for (const [key, a] of all) {
    const n = { ...a, on: on.get(key).size }
    const was = out.get(a.host)
    if (!was || (n.candidate && !was.candidate) || (n.candidate === was.candidate && n.on > was.on)) out.set(a.host, n)
  }
  return out
}

module.exports = { parse, merge }
