// Proxies whose provider says how to reach them, for the form (gate.js, app.js): data only, nothing of it is in the bridge.
// confirmed: somebody with an account there has used it with Mote; until then it is not shown.
export const PRESETS = [
  {
    id: 'pia',
    name: 'Private Internet Access',
    host: 'proxy-nl.privateinternetaccess.com',
    port: 1080,
    words: 'It wants a name and password made for SOCKS5 in your account there, not those of the account. If you have its VPN on this computer, holding to that is the stronger choice: SOCKS5 does not encrypt.',
    confirmed: false
  }
]
export const shownPresets = (list = PRESETS) => list.filter(p => p.confirmed === true)
