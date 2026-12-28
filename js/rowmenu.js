// The menu at the end of a row: which entries it has where. Pure; app.js draws it and does what an entry says.

/**
 * ctx: { kind: what the row is ('song'), queueFull }. -> [{ id, label, why }]; why: the reason it cannot be pressed now,
 * '' when it can. Nothing to offer: [].
 */
export function rowMenu ({ kind, queueFull = false } = {}) {
  if (kind !== 'song') return []
  const why = queueFull ? 'The queue is full' : ''
  return [
    { id: 'play-next', label: 'play next', why },
    { id: 'queue-add', label: 'add to queue', why }
  ]
}
