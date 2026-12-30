// The facts of the bridge's two test drivers (GET /net/drivers), as different as two networks can be. Both are invented.
export const EXAMPLE = {
  id: 'example', name: 'Example', rules: 'https://rules.example.org/', foreign: true, can: ['search', 'browse', 'share'], kinds: ['music'], shares: ['music'],
  sources: 'persons', account: 'user-pass', firstSignInMakesAccount: true, newEachStart: true, passwordReset: false, onePlace: true, oneAnswer: true, lists: true,
  nameForm: { min: 1, max: 30, chars: 'ascii' }, unusedNameDays: 30, link: { scheme: 'example', says: 'where' }, madeUpNames: 'unsaid', clearLogin: true, clearData: true, checks: false, line: true,
  ordered: true, listSeen: true, sharersFirst: true,
  seen: { operator: ['name', 'password', 'address', 'searches'], others: ['name', 'presence', 'address', 'searches', 'list'] },
  limits: { searchesAMinute: null, collect: 10, signInsADay: null, sameAddress: null }, hosts: ['server.example.org'], talk: { direct: false, rooms: false }
}
export const SHELF = {
  id: 'shelf', name: 'Shelf', rules: null, foreign: false, can: ['browse'], kinds: ['film', 'book'], shares: [],
  sources: 'servers', account: 'none', firstSignInMakesAccount: false, newEachStart: false, passwordReset: false, onePlace: false, oneAnswer: false, lists: true,
  nameForm: null, unusedNameDays: null, link: { scheme: 'shelf', says: 'what' }, madeUpNames: 'unsaid', clearLogin: false, clearData: false, checks: true, line: false,
  ordered: false, listSeen: false, sharersFirst: false, seen: { operator: ['address', 'searches', 'fetches'], others: [] },
  limits: { searchesAMinute: 30, collect: null, signInsADay: null, sameAddress: null }, hosts: [], talk: { direct: false, rooms: false }
}
