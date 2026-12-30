// A song from a network whose bytes are not there: in line, asked, or not to be had. The bridge's own words decide what
// the player says (bridge/API.md, "of a file that still arrives"), so that an error of the audio element is never taken
// for a format the browser cannot play while not a byte of the file is here. Pure; app.js asks and draws.

export const WAIT_STALL = 15 // seconds without a byte before a song that is being sent is said to have stopped
export const PROBE_MS = 3000 // between two questions for the first byte, unless the bridge names a longer time

const FAILED = {
  offline: [w => `${w} is not there now.`, true],
  refused: [w => `${w} did not give it to you.`, false],
  full: [w => `The line at ${w} is full.`, true],
  gone: [w => `${w} does not have it any more.`, false],
  unreachable: [w => `${w} cannot be reached.`, true],
  changed: [w => `What ${w} sent was not what the list said.`, false],
  slow: [w => `${w} has not answered for a while.`, true],
  cut: [w => `The connection to ${w} was cut.`, true],
  limit: [w => `${w} was asked for too much for now.`, true],
  disk: [() => 'There is no room on this disk.', true]
}

/** A stranger's name, on one line, cut, and kept apart from the words around it. */
export function whoWords (name) {
  const s = Array.from(String(name ?? '').replace(/[\p{Cc}\p{Cf}\p{Cs}\s]+/gu, ' ').trim())
  return s.length ? '\u2068' + (s.length > 40 ? s.slice(0, 39).join('') + '…' : s.join('')) + '\u2069' : 'that person'
}

const nth = n => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th')
/** What stands after "in line". place: how many are before; 0 is next; null: the bridge did not say. */
export const lineDetail = (place, who) => place === 0 ? `next at ${who}` : place > 0 ? `${nth(place)} at ${who}` : `at ${who}`

const placeIn = text => { const m = /place (\d{1,6})/.exec(String(text ?? '')); return m ? Number(m[1]) : null }
const out = (kind, label, detail, { retry = false, wait = false } = {}) => ({ kind, label, detail, retry, wait, warn: !wait })

/**
 * What stands in the way of the song, or null when its bytes can be had.
 * whole: all of it is here; row: the file's row in "fetching now" (downloads.js), else null; probe: the answer to a
 * request for its first byte, { ok, status, word (x-mote-status), busy, text }, null before one, status 0 when the
 * bridge had not answered within its time; person: who has it; net: the network's name; closed: the gate is closed;
 * idle: seconds without a new byte while it plays, null before it began.
 * -> { kind, label, detail, retry: "try again" helps, wait: it may still come by itself, warn }
 */
export function netWait ({ whole = false, row = null, probe = null, person = '', net = 'the network', closed = false, idle = null } = {}) {
  if (whole) return null
  const who = whoWords(person)
  const word = probe && !probe.ok ? probe.word : null
  const status = row?.status
  if (closed || word === 'stopped' || status === 'stopped') return out('stopped', 'stopped', 'Nothing is asked and nothing is sent.', { wait: true })
  if (word === 'off') return out('off', 'cannot play', `${net} is off.`)
  if (word === 'signed-out' || word === 'refused') return out('off', 'cannot play', `You are not signed in to ${net}.`)
  if (word === 'no-driver') return out('off', 'cannot play', `This bridge does not know ${net}.`)
  if (probe?.busy) return out('busy', 'cannot play', 'The bridge has too many files open at once. Close another player or tab.', { retry: true })
  if (status === 'failed') {
    const [say, retry] = Object.hasOwn(FAILED, row.why) ? FAILED[row.why] : [() => 'It could not be fetched.', true]
    return out('failed', 'cannot play', say(who), { retry })
  }
  if (status === 'paused') return out('paused', 'paused', 'Held under fetching now.', { retry: true })
  if (probe?.status === 404) return out('gone', 'cannot play', 'The bridge no longer has this file.')
  if (probe?.status === 409) return out('paused', 'paused', 'The bridge is not fetching this file.', { retry: true })
  // it sends: only a long silence is worth a word
  if (idle != null) {
    if (status === 'queued') return out('line', 'in line', lineDetail(row.place, who), { wait: true })
    if (idle >= WAIT_STALL) return { ...out('slow', 'buffering', `No bytes from ${who} for a while.`, { retry: true, wait: true }), warn: true }
    return null
  }
  if (probe?.ok) return null
  if (status === 'queued' || word === 'queued') return out('line', 'in line', lineDetail(row?.place ?? placeIn(probe?.text), who), { wait: true })
  if (word === 'connecting') return out('signin', 'signing in', `to ${net}`, { wait: true })
  return out('asking', 'asking', who, { wait: true })
}

/**
 * The song whose turn it is does not start: which of the list goes on in its place? now: 'wait' (in line, asked, not
 * begun) or 'dead' (not to be had); later: the songs that would follow it, in order, each 'ready' (whole here, or its
 * bytes are coming), 'wait' or 'dead'. -> { go: index into later, owe: those passed over that still wait } | null: none
 * goes on in its place (a waiting one is waited for, after a dead one playback ends).
 */
export function holdOver (now, later) {
  let go = later.indexOf('ready')
  if (go < 0 && now === 'dead') go = later.indexOf('wait')
  if (go < 0) return null
  return { go, owe: later.slice(0, go).flatMap((s, i) => s === 'wait' ? [i] : []) }
}
