// The way back to where a recording was heard, after a switch from reading. The place heard is stored in one place only, and a switch
// would write over it: so nothing is written before the recording really played on from the new place, and then the one that was
// left is kept beside it, over a reload too, until ten minutes were heard in all or it was taken. Of several switches in a row it is the
// first. Decisions only; app.js has the player.
// Stored: the preference `back`, "<torrent>:<first file>|<seconds, or f for finished>|<when the place heard was last written here>|
// <seconds heard since>", at most three, in this browser only. One that was heard on elsewhere since is out of date, and is dropped.

export const BACK = { heard: 600, near: 60, began: 1, rows: 3, size: 200 }
const ROW = /^([0-9a-f]{40}:\d{1,6})\|(f|\d{1,7})\|(\d{1,11})\|(\d{1,3})$/
export const backRows = text => String(text ?? '').split(',').map(x => ROW.exec(x)).filter(Boolean).slice(0, BACK.rows).map(([, k, t, at, heard]) => ({ k, T: t === 'f' ? null : +t, done: t === 'f', at: +at, heard: +heard }))
const textOf = rows => {
  const all = rows.slice(0, BACK.rows).map(r => r.k + '|' + (r.done ? 'f' : Math.floor(r.T)) + '|' + Math.floor(r.at) + '|' + Math.floor(r.heard))
  while (all.join(',').length > BACK.size) all.pop()
  return all.join(',')
}

/** pref(): the stored text; setPref(text or null); now(): seconds. k: pairkeep.js recordingKey(). last: when it was last heard, as far as the library knows. */
export function createHeardBack ({ pref, setPref, now = () => Math.floor(Date.now() / 1000) }) {
  let key = null
  let row = null // { k, T, done, at, heard }: on offer
  let pending = null // { first, from, last }: switched, and not heard yet
  const keep = r => {
    const text = textOf([...(r ? [r] : []), ...backRows(pref()).filter(x => x.k !== key)])
    if (text !== (pref() ?? '')) setPref(text || null)
  }
  const stored = last => {
    const r = backRows(pref()).find(x => x.k === key)
    return r && last <= r.at + 1 ? r : null
  }
  const left = was => !was.started || (!was.finished && was.T == null) ? null : { k: key, T: was.finished ? null : was.T, done: !!was.finished, heard: 0 }
  const settle = () => {
    if (!pending) return false
    row = pending.first && { ...pending.first, at: now() }
    pending = null
    keep(row)
    return true
  }
  return {
    get key () { return key },
    get pending () { return !!pending },
    /** What the dock offers: { T, done } or null. */
    get first () { return pending ? pending.first : row },
    /** The recording is asked to play from a page of the book. was: where it stands { T, started, finished }. */
    switched (k, was, last) {
      if (k !== key) { key = k; row = null; pending = null }
      const before = pending ? pending.first : row && last <= row.at + 1 ? row : stored(last)
      pending = { first: before ?? left(was), from: null, last }
    },
    /** It plays from T by any other way. here: it is in the dock already, so what was switched to is left for good. */
    plays (k, T, last, here) {
      if (k === key && here) { settle(); return }
      key = k; pending = null
      row = stored(last)
      // nothing to go back to: it stands there
      if (row && !row.done && T != null && Math.abs(row.T - T) <= BACK.near) row = null
      if (!row) keep(null)
    },
    /** So many seconds were heard, and the recording stands at T. -> true when a switch has just become the place heard */
    heard (seconds, T) {
      if (pending) {
        if (T == null) return false
        if (pending.from == null || T < pending.from) { pending.from = T; return false }
        return T - pending.from >= BACK.began && settle()
      }
      if (row && (row.heard += seconds) >= BACK.heard) { row = null; keep(null) }
      return false
    },
    settle,
    /** The library knows a later place than this browser wrote. was: that place. -> true when what was on offer is out of date */
    newer (last, was) {
      if (pending) {
        if (last <= pending.last + 1) return false
        pending.first = left(was); pending.last = last
        return true
      }
      if (!row || last <= row.at + 1) return false
      row = null; keep(null)
      return true
    },
    /** What is of a torrent that left the library goes. has(torrent): is it there? */
    tidy (has) {
      const there = k => has(k.slice(0, 40))
      if (key && !there(key)) key = row = pending = null
      const rows = backRows(pref()); const rest = rows.filter(r => there(r.k))
      if (rest.length < rows.length) setPref(textOf(rest) || null)
    },
    /** The place heard was written here. */
    saved () { if (row && now() > row.at) { row.at = now(); keep(row) } },
    /** It is gone back to, or of no use any more. -> { T, done } or null */
    take () { const r = pending ? pending.first : row; row = pending = null; keep(null); return r },
    /** Nothing plays any more: what is stored stays. */
    clear () { key = row = pending = null }
  }
}
