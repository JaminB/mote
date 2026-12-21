'use strict'
// Languages: one tag per language (what Mote's track takes), its name, and every code the services use.

const LANGUAGES = [
  ['en', 'English', 'eng'], ['es', 'Spanish', 'spa'], ['fr', 'French', 'fre fra'], ['de', 'German', 'ger deu'],
  ['it', 'Italian', 'ita'], ['pt', 'Portuguese', 'por'], ['pt-BR', 'Portuguese (Brazil)', 'pob'], ['nl', 'Dutch', 'dut nld'],
  ['sv', 'Swedish', 'swe'], ['da', 'Danish', 'dan'], ['no', 'Norwegian', 'nor nob'], ['fi', 'Finnish', 'fin'],
  ['pl', 'Polish', 'pol'], ['ru', 'Russian', 'rus'], ['tr', 'Turkish', 'tur'], ['ar', 'Arabic', 'ara'],
  ['he', 'Hebrew', 'heb'], ['ja', 'Japanese', 'jpn'], ['ko', 'Korean', 'kor'], ['zh', 'Chinese', 'chi zho zht zhe'],
  ['bg', 'Bulgarian', 'bul'], ['hr', 'Croatian', 'hrv'], ['cs', 'Czech', 'cze ces'], ['et', 'Estonian', 'est'],
  ['el', 'Greek', 'gre ell'], ['hi', 'Hindi', 'hin'], ['hu', 'Hungarian', 'hun'], ['id', 'Indonesian', 'ind'],
  ['fa', 'Persian', 'per fas'], ['ro', 'Romanian', 'rum ron'], ['sr', 'Serbian', 'scc srp'], ['sk', 'Slovak', 'slo slk'],
  ['sl', 'Slovenian', 'slv'], ['th', 'Thai', 'tha'], ['uk', 'Ukrainian', 'ukr'], ['vi', 'Vietnamese', 'vie']
].map(([tag, name, codes]) => ({ tag, name, codes: codes.split(' ') }))

/** A service's code or a tag -> our tag, or '' for a language not in the table. */
function toTag (code) {
  const c = String(code || '').trim().toLowerCase()
  const hit = LANGUAGES.find(l => l.tag.toLowerCase() === c || l.codes.includes(c))
  return hit ? hit.tag : ''
}

function langName (tag) {
  const hit = LANGUAGES.find(l => l.tag === tag)
  return hit ? hit.name : String(tag || 'unknown')
}

/**
 * The language a file name ends in ("film.he.srt"), when it is not the one the service gave: uploads are
 * sometimes filed under the wrong language. Two letters count only in lower case and when they are not also
 * a common title word ("Say.No.srt"); "hi" there means hearing impaired.
 */
function otherLang (fileName, tag) {
  const m = /[._-]([a-z]{2}|[A-Za-z]{3})\.(?:srt|vtt|sub|ass|ssa)$/.exec(String(fileName || ''))
  const named = m && !['hi', 'it', 'no', 'id'].includes(m[1]) ? toTag(m[1]) : ''
  return named && named.split('-')[0] !== String(tag).split('-')[0] ? named : ''
}

module.exports = { LANGUAGES, toTag, langName, otherLang }
