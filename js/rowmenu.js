// The menu at the end of a row: which entries it has where. Pure; app.js draws it and does what an entry says.

/**
 * ctx: { kind: what the row is ('song'), queueFull, dockEmpty: a song would play at once }, or for the song the playing view
 * shows { kind: 'playing', loading, kept: it came back after a reload and nothing is loaded, rate }.
 * -> [{ id, label, why, note }]; why: the reason it cannot be pressed now, '' when it can; note: a second line that stops
 * nothing. Nothing to offer: [].
 */
export function rowMenu ({ kind, queueFull = false, dockEmpty = false, loading = false, kept = false, rate = 1 } = {}) {
  if (kind === 'playing') {
    const stop = { id: 'stop', label: 'stop', why: '' }
    if (loading) return [stop]
    return [{ id: 'share', label: 'share', why: '' }, { id: 'download', label: 'download', why: '' }, ...(kept ? [] : [{ id: 'speed', label: 'speed', why: '', note: rate + '×' }]), stop]
  }
  if (kind !== 'song') return []
  const why = queueFull && !dockEmpty ? 'The queue is full' : ''
  return [
    { id: 'play-next', label: 'play next', why },
    { id: 'queue-add', label: 'add to queue', why }
  ]
}
