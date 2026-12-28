// Opening the sound output without stopping the page. Chrome asks its audio process inside `new AudioContext()`
// and waits up to 10 s for it, the page standing still meanwhile. Opened without a device and given one afterwards,
// it does not. Until then its clock runs and nothing is heard, so whoever plays through it waits for `ready`.

// Where the browser can change a context's output. Android: untested, as before there.
const later = () => 'setSinkId' in (globalThis.AudioContext?.prototype ?? {}) && !/android/i.test(globalThis.navigator?.userAgent ?? '')

/**
 * options: as for AudioContext. -> { ctx, ready }: ready is true, or a promise that settles once the system's
 * output is connected; it rejects when that failed. plain: open it the ordinary way, which may stop the page.
 */
export function openOutput (options = {}, { plain = false } = {}) {
  if (plain || !later()) return { ctx: new AudioContext(options), ready: true }
  const ctx = new AudioContext({ ...options, sinkId: { type: 'none' } })
  return { ctx, ready: ctx.setSinkId('') }
}
