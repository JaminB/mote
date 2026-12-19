// Internet Archive search for Mote. Uses only the plugin API (PLUGINS.md): mote.net.fetch to the one
// declared host, mote.parse.text to turn item descriptions (HTML) into plain text.
const ia = require('./lib/ia.js')

async function search ({ query, page = 1 }) {
  const res = await mote.net.fetch({ url: ia.searchUrl(query, page), as: 'json', headers: { Accept: 'application/json' } })
  if (res.status !== 200) throw new Error('the Internet Archive answered ' + res.status)
  const { docs, more } = ia.page(res.body, page)
  const items = []
  for (const d of docs) {
    const html = typeof d.description === 'string' ? d.description : Array.isArray(d.description) ? d.description.join(' ') : ''
    // descriptions are HTML written by uploaders: the host's inert parser reads the text out of them
    const summary = html ? (await mote.parse.text(html.slice(0, 20000))).slice(0, 140) : ''
    items.push(ia.item(d, summary))
  }
  return { items, more }
}

module.exports = { search }
