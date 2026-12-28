import { afterEach, describe, it, expect, vi } from 'vitest'
import { openOutput } from '../js/audioout.js'

afterEach(() => vi.unstubAllGlobals())
const made = []
const old = () => class { constructor (o) { made.push(o) } }
const able = () => class { constructor (o) { made.push(o) } setSinkId (id) { this.to = id; return Promise.resolve() } }

describe('openOutput', () => {
  it('opens without a device, then asks for the system\'s own', async () => {
    vi.stubGlobal('AudioContext', able())
    const { ctx, ready } = openOutput({ sampleRate: 48000 })
    expect(made.pop()).toEqual({ sampleRate: 48000, sinkId: { type: 'none' } })
    expect(ctx.to).toBe('')
    expect(ready).toBeInstanceOf(Promise)
  })
  it('opens the ordinary way where the output cannot be changed, on Android, and when asked to', () => {
    vi.stubGlobal('AudioContext', old())
    expect(openOutput({ sampleRate: 48000 }).ready).toBe(true)
    vi.stubGlobal('AudioContext', able())
    expect(openOutput({ sampleRate: 48000 }, { plain: true }).ready).toBe(true)
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 15; wv) Chrome/140' })
    expect(openOutput({ sampleRate: 48000 }).ready).toBe(true)
    expect(made.splice(0)).toEqual(Array(3).fill({ sampleRate: 48000 }))
  })
})
