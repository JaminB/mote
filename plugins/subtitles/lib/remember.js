'use strict'
// The last few subtitles used, kept in the plugin's own storage with their text, so one press puts them
// back when the video is opened again, also with no network. kv is mote.storage.

const KEEP = 8
const MAX_TEXT = 300000
const ORDER = 'order'
const keyOf = (h, i) => 'sub:' + h + ':' + i

async function order (kv) {
  const v = await kv.get(ORDER)
  return Array.isArray(v) ? v.filter(k => typeof k === 'string') : []
}

/** The keys of everything kept, newest first; entries the order lost (two tabs writing it) come last. */
async function kept (kv) {
  const known = await order(kv)
  const all = (await kv.keys()).filter(k => k.startsWith('sub:'))
  return [...known.filter(k => all.includes(k)), ...all.filter(k => !known.includes(k))]
}

async function recall (kv, h, i) {
  const v = await kv.get(keyOf(h, i))
  return v && typeof v === 'object' && typeof v.text === 'string' ? v : null
}

/** Keep one file's subtitles as the newest, dropping the oldest past KEEP or when storage is full. */
async function remember (kv, h, i, sub) {
  if (sub.text.length > MAX_TEXT) {
    await forget(kv, h, i) // an older choice for this file is no longer the last one
    return false
  }
  const key = keyOf(h, i)
  let keys = [key, ...(await kept(kv)).filter(k => k !== key)]
  for (const old of keys.slice(KEEP)) await kv.delete(old)
  keys = keys.slice(0, KEEP)
  for (;;) {
    try {
      await kv.set(key, sub)
      break
    } catch (err) {
      if (keys.length < 2) throw err
      await kv.delete(keys.pop())
    }
  }
  await kv.set(ORDER, keys)
  return true
}

async function forget (kv, h, i) {
  const key = keyOf(h, i)
  await kv.delete(key)
  await kv.set(ORDER, (await order(kv)).filter(k => k !== key))
}

module.exports = { remember, recall, forget, KEEP, MAX_TEXT }
