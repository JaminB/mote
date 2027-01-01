// The remote's half of a connect code, taken at once by the Android app after it took the library half: the Mote is stored
// as the remote itself stores one (pad-pair.js), and connected to once, so that the other side binds the link to this phone.
// Pure: app.js gives the storage and the connection.
import { addTv, addedTv, checkPhone, readPhone, usedTv, withoutAdded } from './pad-pair.js'

/**
 * Is the remote's half of a code taken with its library? Only by the app, which can be a remote, and not where the code is of this
 * device itself. whose: what the owner said of the device the code is from ('mine', 'other', 'only' to see its library and no more, or
 * nothing yet): with somebody else's the half is left alone, since a remote controls that Mote.
 */
export const takesHalf = ({ app, able, pair, rooms = [], whose }) => !!app && !!able && !!pair && !['other', 'only'].includes(whose) && !rooms.includes(pair.room)

/**
 * pair: the code's { room, id, key, h? }; store: localStorage; key: the remote's record; connect({ tv, inst, name }) ->
 * a session { name, close() } (pad-client.js connectPad). -> does this phone control that Mote now? Where it does not,
 * the record is what it was: a link that did not connect is of no use later.
 */
export async function claimRemote ({ pair, store, key, connect, now = Date.now }) {
  const load = () => { try { return readPhone(store.getItem(key)) || checkPhone(null) } catch { return checkPhone(null) } }
  const save = rec => { try { store.setItem(key, JSON.stringify(rec)); return true } catch { return false } }
  const before = load()
  const next = addTv(before, pair, now())
  if (!save(next)) return false // the other side binds the link to an install id that must be kept
  try {
    const session = await connect({ tv: next.tvs[0], inst: next.inst, name: next.name })
    save(usedTv(load(), pair.room, session.name, now()))
    session.close()
    return true
  } catch {
    save(withoutAdded(load(), addedTv(before, next, pair)))
    return false
  }
}
