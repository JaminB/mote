// Which plugins of this repository are in mote-plugins.json, and which are not yet (scripts/plugin.mjs validate). Pure.

/** Plugins that are finished and not offered yet, by folder, each with the reason. The change that lists one takes it out here. */
export const NOT_LISTED_YET = {
  'proxy-finder': 'it needs API level 11, which the page offers from the change that goes with bridge 0.11.0'
}

/**
 * Every plugin folder is listed, or named above.
 * dirs: the folders under plugins/; listed: the index's paths; waits: NOT_LISTED_YET (another repository has none).
 * needs: the API level of each that waits; level: what the page offers. One waits only until the page offers what it needs.
 * -> { problems, notes }
 */
export function indexProblems (dirs, listed, waits = {}, needs = {}, level = 0) {
  const problems = []
  const notes = []
  for (const d of dirs) {
    const why = Object.hasOwn(waits, d) ? waits[d] : null
    const is = listed.has('plugins/' + d)
    if (is && why) problems.push(`plugins/${d} is listed and also named as not listed yet: take it out of scripts/plugin-index.mjs`)
    else if (why && !(needs[d] > level)) problems.push(`plugins/${d} has to be listed now: the page offers API level ${level}. Take it out of scripts/plugin-index.mjs`)
    else if (why) notes.push(`not listed yet: plugins/${d}, ${why}`)
    else if (!is) problems.push(`plugins/${d} is not listed`)
  }
  for (const d of Object.keys(waits)) if (!dirs.includes(d)) problems.push(`plugins/${d} is named in scripts/plugin-index.mjs and is not there`)
  return { problems, notes }
}
