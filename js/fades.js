// Songs that run into each other: how long, whether at all, how loud each is, and the words in settings. Pure; the two
// elements are decks.js's, the timer app.js's.
export const FADES = [0, 2, 4, 6, 8, 12] // seconds offered; 0: off
const USUAL = 4
export const SKIP = 0.25 // seconds: a song left by hand goes quiet that fast, then the next one starts
const SHORTEST_SONG = 20
const SHORTEST = 1 // with less than this left, the song ends as it is

/** The stored preference as one of FADES. */
export const fadeOf = pref => FADES.includes(pref) ? pref : USUAL
/** What to store: nothing for the usual one. */
export const fadePref = seconds => seconds === USUAL ? null : seconds

/**
 * How much of the song that plays (its own seconds) is to be heard together with the next one, from now on; 0: nothing, or not
 * yet. setting: seconds as heard; rate: the speed. at, duration: of the one that plays; into: the next one's length.
 * neighbours: the next one follows it on the same album. away: a phone whose page is out of sight. can: volumes can be set and a second element may play.
 * Books and converted files never get here: they have no second element (decks.js mayLoad).
 */
export function fadeNow ({ setting, rate = 1, at, duration, into, neighbours, away, can }) {
  if (!setting || neighbours || away || !can) return 0
  if (!(duration >= SHORTEST_SONG && into >= SHORTEST_SONG && Number.isFinite(duration + into))) return 0
  const left = duration - at
  return left >= SHORTEST && left <= Math.min(setting * rate, duration / 4, into / 4) ? left : 0
}

/** How loud each is at p of the way, 0 to 1: together always as loud as one. */
export function gains (p) {
  if (p >= 1) return { out: 0, into: 1 }
  const x = Math.max(0, p) * Math.PI / 2
  return { out: Math.cos(x), into: Math.sin(x) }
}

/** What the setting does, for settings. settable: the browser lets a page set the volume; can: and play a second element. -> lines */
export function fadeWords (setting, { settable = true, can = true } = {}) {
  if (!settable) return ['This browser does not let a page set the volume, so songs do not fade here. Each song plays to its end, then the next one starts.']
  if (!can) return ['This browser did not play a second song beside the one that plays, so songs do not fade now. Each song plays to its end, then the next one starts. Mote tries again when you open it anew.']
  if (!setting) return ['Each song plays to its end, then the next one starts.']
  return [
    `The last ${setting} seconds of a song and the first ${setting} of the next are heard together: one gets quieter, the other louder. In a short song it is a quarter of it at most.`,
    'Songs that follow each other on an album do not fade, nor do audiobooks, converted files, or songs under 20 seconds. On a phone or tablet songs fade only while Mote is in sight.'
  ]
}
